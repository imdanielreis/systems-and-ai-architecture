import database from "../infra/database-postgres.js";

async function sendInitialAccount() {
  const conn1 = await database.getNewClient();

  try {
    await conn1.query("BEGIN");
    await conn1.query(
      "INSERT INTO accounts (id, balance, version) VALUES ($1, $2, $3)",
      [1, 1_000_000, 1],
    );
    await conn1.query("COMMIT");
  } catch (error) {
    await conn1.query("ROLLBACK");
    throw error;
  } finally {
    await conn1.end();
  }
}

async function proveOptimisticLockSerialization() {
  const setInitialVersion = 1;
  const setInitialBalance = 1_000_000.0;
  const firstWithdrawal = 10;
  const secondWithdrawal = 15; // Teste também com 25 para ver a recusa após o retry
  const accountId = 1;
  const maxRetries = 3;

  const conn1 = await database.getNewClient();
  const conn2 = await database.getNewClient();
  const monitor = await database.getNewClient();

  try {
    // 0. Garante estado inicial determinístico (balance = 30, version = 1)
    await monitor.query(
      "UPDATE accounts SET balance = $1, version = $2 WHERE id = $3",
      [setInitialBalance, setInitialVersion, accountId],
    );

    // 1. Ambas as conexões leem o mesmo snapshot antes de qualquer escrita (sem lock)
    const { rows: conn1Rows } = await conn1.query(
      "SELECT balance, version FROM accounts WHERE id = $1",
      [accountId],
    );
    const { rows: initialConn2Rows } = await conn2.query(
      "SELECT balance, version FROM accounts WHERE id = $1",
      [accountId],
    );

    const conn1Balance = Number(conn1Rows[0]?.balance);
    const conn1Version = Number(conn1Rows[0]?.version);
    console.log(
      `Snapshot inicial -> conn1: { balance: ${conn1Balance}, version: ${conn1Version} } | conn2: { balance: ${initialConn2Rows[0]?.balance}, version: ${initialConn2Rows[0]?.version} }`,
    );

    // 2. conn1 vence a corrida e incrementa version (1 -> 2)
    if (conn1Balance < firstWithdrawal) {
      throw new Error("Saldo insuficiente para o primeiro saque");
    }

    const balanceAfterFirstWithdrawal = conn1Balance - firstWithdrawal;
    const { rowCount: conn1RowCount } = await conn1.query(
      `UPDATE accounts
          SET balance = $1,
              version = version + 1
        WHERE id = $2
          AND version = $3`,
      [balanceAfterFirstWithdrawal, accountId, conn1Version],
    );

    console.log(
      `conn1 atualizou com sucesso (rowCount=${conn1RowCount}). Novo saldo: ${balanceAfterFirstWithdrawal}, nova version: ${conn1Version + 1}`,
    );

    // 3. Inspeciona pg_locks: prova que nenhuma trava ficou retida entre leitura e escrita
    const { rows: lockRows } = await monitor.query(
      `SELECT pid, locktype, relation::regclass AS table_name, mode, granted
         FROM pg_locks
        WHERE pid IN ($1, $2)
          AND (relation = 'accounts'::regclass OR locktype = 'transactionid');`,
      [conn1.processID, conn2.processID],
    );
    console.log("Locks ativos no banco durante a disputa otimista:");
    console.table(lockRows);

    // 4. conn2 tenta gravar usando o snapshot obsoleto na tentativa 1 e entra no retry loop
    let conn2Result = { committed: false, reason: "Excedeu maxRetries" };

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      // Na tentativa 1 usa o snapshot já lido em paralelo; nas seguintes relê o banco
      const snapshot =
        attempt === 1
          ? initialConn2Rows[0]
          : (
              await conn2.query(
                "SELECT balance, version FROM accounts WHERE id = $1",
                [accountId],
              )
            ).rows[0];

      const currentBalance = Number(snapshot.balance);
      const currentVersion = Number(snapshot.version);

      if (currentBalance < secondWithdrawal) {
        conn2Result = {
          committed: false,
          attempts: attempt,
          readBalance: currentBalance,
          reason: `Saldo insuficiente (${currentBalance}) para saque de ${secondWithdrawal}`,
        };
        break;
      }

      const finalBalance = currentBalance - secondWithdrawal;
      const { rowCount } = await conn2.query(
        `UPDATE accounts
            SET balance = $1,
                version = version + 1
          WHERE id = $2
            AND version = $3`,
        [finalBalance, accountId, currentVersion],
      );

      if (rowCount === 0) {
        console.log(
          `[conn2 - Tentativa ${attempt}] Conflito otimista detectado (version=${currentVersion} obsoleta, rowCount=0). Reexecutando...`,
        );
        continue;
      }

      conn2Result = {
        committed: true,
        attempts: attempt,
        readBalance: currentBalance,
        writtenBalance: finalBalance,
      };
      break;
    }

    console.log("Resultado conn2:", conn2Result);

    // 5. Validação final do estado persistido
    const { rows: finalRows } = await monitor.query(
      "SELECT balance, version FROM accounts WHERE id = $1",
      [accountId],
    );
    console.log("Estado final no banco:", finalRows[0]);
  } finally {
    await conn1.end();
    await conn2.end();
    await monitor.end();
  }
}

async function provePessimisticLockSerialization() {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  //faça a variação de saldo para testar as diferentes tentativas de saque
  const setInitialBalance = 30;
  const firstWithdrawal = 10;
  const secondWithdrawal = 25;
  const accountId = 1;

  const conn1 = await database.getNewClient();
  const conn2 = await database.getNewClient();
  const monitor = await database.getNewClient();

  try {
    // 0. Garante estado inicial determinístico (saldo = 30) para repetir o teste
    await monitor.query("UPDATE accounts SET balance = $1 WHERE id = $2", [
      setInitialBalance,
      accountId,
    ]);

    // 1. conn1 inicia a transação, trava a linha e processa o primeiro saque (30 -> 10)
    await conn1.query("BEGIN");

    const { rows: conn1Rows } = await conn1.query(
      "SELECT balance FROM accounts WHERE id = $1 FOR UPDATE",
      [accountId],
    );

    const initialBalance = Number(conn1Rows[0]?.balance);
    console.log(`Saldo inicial lido por conn1: ${initialBalance}`);

    if (initialBalance < firstWithdrawal) {
      throw new Error("Saldo insuficiente para o primeiro saque");
    }

    const balanceAfterFirstWithdrawal = initialBalance - firstWithdrawal;
    await conn1.query("UPDATE accounts SET balance = $1 WHERE id = $2", [
      balanceAfterFirstWithdrawal,
      accountId,
    ]);

    // 2. conn2 tenta ler a mesma linha FOR UPDATE e fica suspensa aguardando conn1
    const conn2Task = (async () => {
      try {
        await conn2.query("BEGIN");
        await conn2.query("SET LOCAL lock_timeout = '3s'");

        const { rows: conn2Rows } = await conn2.query(
          "SELECT balance FROM accounts WHERE id = $1 FOR UPDATE",
          [accountId],
        );

        // Executa somente após conn1 comitar, já enxergando o saldo atualizado (10)
        const balanceAfterConn1 = Number(conn2Rows[0]?.balance);

        if (balanceAfterConn1 < secondWithdrawal) {
          await conn2.query("ROLLBACK");
          return {
            committed: false,
            readBalance: balanceAfterConn1,
            reason: `Não é possível realizar o saque: saldo insuficiente (${balanceAfterConn1}) para saque de ${secondWithdrawal}`,
          };
        }

        const finalBalance = balanceAfterConn1 - secondWithdrawal;
        await conn2.query("UPDATE accounts SET balance = $1 WHERE id = $2", [
          finalBalance,
          accountId,
        ]);

        await conn2.query("COMMIT");
        return {
          committed: true,
          readBalance: balanceAfterConn1,
          writtenBalance: finalBalance,
        };
      } catch (error) {
        await conn2.query("ROLLBACK");
        return { committed: false, reason: error.message };
      }
    })();

    // 3. Aguarda conn2 entrar na fila do lock manager e inspeciona pg_locks
    await sleep(50);

    const { rows: lockRows } = await monitor.query(
      `SELECT
         pid,
         locktype,
         relation::regclass AS table_name,
         mode,
         granted
       FROM pg_locks
       WHERE pid IN ($1, $2)
         AND (relation = 'accounts'::regclass OR locktype = 'transactionid')
       ORDER BY pid, granted DESC;`,
      [conn1.processID, conn2.processID],
    );

    console.log(
      `conn1 PID: ${conn1.processID} | conn2 PID: ${conn2.processID}`,
    );
    console.table(lockRows);

    // 4. conn1 comita o primeiro saque (saldo = 10) e libera o lock para conn2
    await conn1.query("COMMIT");
    console.log(
      `conn1 comitada com sucesso. Saldo após 1º saque: ${balanceAfterFirstWithdrawal}`,
    );

    const conn2Result = await conn2Task;
    console.log("Resultado conn2:", conn2Result);

    // 5. Validação final do saldo persistido (deve permanecer em 10)
    const { rows: finalRows } = await monitor.query(
      "SELECT balance FROM accounts WHERE id = $1",
      [accountId],
    );
    console.log(`Saldo final no banco: ${finalRows[0]?.balance}`);
  } catch (error) {
    await conn1.query("ROLLBACK");
    throw error;
  } finally {
    await conn1.end();
    await conn2.end();
    await monitor.end();
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runNoLockDebit(pool, accountId, amount, thinkTimeMs = 0) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const { rows } = await client.query(
      "SELECT balance FROM accounts WHERE id = $1",
      [accountId],
    );

    const currentBalance = Number(rows[0]?.balance ?? 0);
    if (thinkTimeMs > 0) {
      await sleep(thinkTimeMs);
    }

    if (currentBalance < amount) {
      await client.query("ROLLBACK");
      return {
        success: false,
        retries: 0,
        pid: client.processID,
        readBalance: currentBalance,
        reason: "Saldo insuficiente",
      };
    }

    const newBalance = currentBalance - amount;
    await client.query("UPDATE accounts SET balance = $1 WHERE id = $2", [
      newBalance,
      accountId,
    ]);

    await client.query("COMMIT");
    return {
      success: true,
      retries: 0,
      pid: client.processID,
      readBalance: currentBalance,
      writtenBalance: newBalance,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function runPessimisticDebit(pool, accountId, amount, thinkTimeMs = 0) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const { rows } = await client.query(
      "SELECT balance FROM accounts WHERE id = $1 FOR UPDATE",
      [accountId],
    );

    const currentBalance = Number(rows[0]?.balance ?? 0);
    if (currentBalance < amount) {
      await client.query("ROLLBACK");
      return {
        success: false,
        retries: 0,
        pid: client.processID,
        readBalance: currentBalance,
        reason: "Saldo insuficiente",
      };
    }

    if (thinkTimeMs > 0) {
      await sleep(thinkTimeMs);
    }

    const newBalance = currentBalance - amount;
    await client.query("UPDATE accounts SET balance = $1 WHERE id = $2", [
      newBalance,
      accountId,
    ]);

    await client.query("COMMIT");
    return {
      success: true,
      retries: 0,
      pid: client.processID,
      readBalance: currentBalance,
      writtenBalance: newBalance,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function runOptimisticDebit(
  pool,
  accountId,
  amount,
  thinkTimeMs = 0,
  maxRetries = 100,
) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    const { rows } = await pool.query(
      "SELECT balance, version FROM accounts WHERE id = $1",
      [accountId],
    );

    const currentBalance = Number(rows[0]?.balance ?? 0);
    const currentVersion = Number(rows[0]?.version);

    if (currentBalance < amount) {
      return {
        success: false,
        retries: attempt - 1,
        readBalance: currentBalance,
        version: currentVersion,
        reason: "Saldo insuficiente",
      };
    }

    if (thinkTimeMs > 0) {
      await sleep(thinkTimeMs);
    }

    const newBalance = currentBalance - amount;
    const { rowCount } = await pool.query(
      `UPDATE accounts
          SET balance = $1,
              version = version + 1
        WHERE id = $2
          AND version = $3`,
      [newBalance, accountId, currentVersion],
    );

    if (rowCount === 1) {
      return {
        success: true,
        retries: attempt - 1,
        readBalance: currentBalance,
        writtenBalance: newBalance,
        previousVersion: currentVersion,
        version: currentVersion + 1,
      };
    }
  }

  return {
    success: false,
    retries: maxRetries,
    conflict: true,
    reason: "Excedeu maxRetries",
  };
}

async function runAtomicDebit(pool, accountId, amount, thinkTimeMs = 0) {
  if (thinkTimeMs > 0) {
    await sleep(thinkTimeMs);
  }

  const { rowCount, rows } = await pool.query(
    `UPDATE accounts
        SET balance = balance - $1,
            version = version + 1
      WHERE id = $2
        AND balance >= $1
      RETURNING balance, version`,
    [amount, accountId],
  );

  if (rowCount === 1) {
    return {
      success: true,
      retries: 0,
      writtenBalance: Number(rows[0].balance),
      version: Number(rows[0].version),
    };
  }

  return { success: false, retries: 0, reason: "Saldo insuficiente" };
}

const DEBIT_STRATEGIES = {
  none: runNoLockDebit,
  pessimistic: runPessimisticDebit,
  optimistic: runOptimisticDebit,
  atomic: runAtomicDebit,
};

const STRATEGIES = [
  { label: "Pessimista", fn: runPessimisticDebit },
  { label: "Otimista", fn: runOptimisticDebit },
  { label: "Atomic Update", fn: runAtomicDebit },
];

const DEFAULT_SCENARIOS = [
  {
    name: "Cenário A - Baixa Contenção",
    accountCount: 1000,
    thinkTimeMs: 0,
    workers: 50,
    opsPerWorker: 10,
    amount: 10,
  },
  {
    name: "Cenário B - Hot Row (Alta Contenção)",
    accountCount: 1,
    thinkTimeMs: 0,
    workers: 100,
    opsPerWorker: 20,
    amount: 50,
  },
  {
    name: "Cenário C - Contenção Moderada (Think Time 25ms)",
    accountCount: 10,
    thinkTimeMs: 25,
    workers: 50,
    opsPerWorker: 10,
    amount: 10,
  },
];

function getPercentile(sortedValues, percentile) {
  if (sortedValues.length === 0) return 0;
  const index = Math.ceil((percentile / 100) * sortedValues.length) - 1;
  return sortedValues[Math.max(0, Math.min(sortedValues.length - 1, index))];
}

async function runBenchmarks(scenarios = DEFAULT_SCENARIOS) {
  const pool = database.getPool(20);
  const report = [];
  const sideBySideReport = [];

  try {
    for (const scenario of scenarios) {
      const byStrategy = {};

      for (const { label, fn } of STRATEGIES) {
        const metrics = await runScenario({
          ...scenario,
          pool,
          name: `${scenario.name} - ${label}`,
          strategyFn: (id, amt, think) => fn(pool, id, amt, think),
        });
        report.push(metrics);
        byStrategy[label] = metrics;
      }

      const p = byStrategy["Pessimista"];
      const o = byStrategy["Otimista"];
      const a = byStrategy["Atomic Update"];

      sideBySideReport.push({
        cenario: scenario.name,
        "pess_ops/s": p?.opsPorSeg,
        "otim_ops/s": o?.opsPorSeg,
        "atom_ops/s": a?.opsPorSeg,
        pess_p50Ms: p?.p50Ms,
        otim_p50Ms: o?.p50Ms,
        atom_p50Ms: a?.p50Ms,
        pess_p95Ms: p?.p95Ms,
        otim_p95Ms: o?.p95Ms,
        atom_p95Ms: a?.p95Ms,
        pess_p99Ms: p?.p99Ms,
        otim_p99Ms: o?.p99Ms,
        atom_p99Ms: a?.p99Ms,
        otim_retries: o?.retries,
        otim_falhas: o?.falhas,
      });
    }

    console.log("\n================ RELATÓRIO FINAL (PERCENTIS) ================");
    console.table(report);

    console.log("\n============= COMPARATIVO LADO A LADO (POR CENÁRIO) =============");
    console.table(sideBySideReport);
  } finally {
    await pool.end();
  }
}

async function runScenario({
  pool,
  name,
  strategyFn,
  accountCount,
  thinkTimeMs,
  workers = 50,
  opsPerWorker = 10,
  amount = 10,
}) {
  const initialBalance = 1_000_000;

  await pool.query("TRUNCATE TABLE accounts");
  await pool.query(
    `INSERT INTO accounts (id, balance, version)
     SELECT g, $1, 1
       FROM generate_series(1, $2) AS g`,
    [initialBalance, accountCount],
  );

  const latencies = [];
  let succeeded = 0;
  let failed = 0;
  let totalRetries = 0;

  const start = performance.now();

  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (let i = 0; i < opsPerWorker; i++) {
        const accountId = Math.floor(Math.random() * accountCount) + 1;
        const opStart = performance.now();
        const result = await strategyFn(accountId, amount, thinkTimeMs);
        latencies.push(performance.now() - opStart);

        totalRetries += result.retries;
        if (result.success) {
          succeeded++;
        } else {
          failed++;
        }
      }
    }),
  );

  const durationMs = performance.now() - start;
  latencies.sort((a, b) => a - b);

  const avgLatencyMs =
    latencies.reduce((sum, val) => sum + val, 0) / latencies.length;
  const throughputOpsSec = (succeeded / durationMs) * 1000;

  const { rows: sumRows } = await pool.query(
    "SELECT SUM(balance) AS total_balance FROM accounts",
  );
  const actualTotal = Number(sumRows[0].total_balance);
  const expectedTotal = accountCount * initialBalance - succeeded * amount;

  const metrics = {
    cenario: name,
    duracaoMs: Number(durationMs.toFixed(2)),
    opsPorSeg: Number(throughputOpsSec.toFixed(2)),
    mediaMs: Number(avgLatencyMs.toFixed(2)),
    p50Ms: Number(getPercentile(latencies, 50).toFixed(2)),
    p90Ms: Number(getPercentile(latencies, 90).toFixed(2)),
    p95Ms: Number(getPercentile(latencies, 95).toFixed(2)),
    p99Ms: Number(getPercentile(latencies, 99).toFixed(2)),
    maxMs: Number((latencies[latencies.length - 1] ?? 0).toFixed(2)),
    sucessos: succeeded,
    falhas: failed,
    retries: totalRetries,
    saldoIntegro: actualTotal === expectedTotal,
  };

  console.log(`\n=== ${name} ===`);
  console.table(metrics);

  return metrics;
}

async function simulateConcurrentWithdrawals({
  pool: externalPool,
  strategy = "pessimistic",
  initialBalance = 1000,
  withdrawAmount = 100,
  workers = 15,
  thinkTimeMs = 50,
  maxRetries = 100,
  accountId = 1,
} = {}) {
  const strategyFn = DEBIT_STRATEGIES[strategy];
  if (!strategyFn) {
    throw new Error(`Estratégia inválida: '${strategy}'`);
  }

  const ownsPool = !externalPool;
  const activePool = externalPool || database.getPool(Math.max(20, workers + 2));

  try {
    await activePool.query(
      `INSERT INTO accounts (id, balance, version)
       VALUES ($1, $2, 1)
       ON CONFLICT (id) DO UPDATE SET balance = EXCLUDED.balance, version = 1;`,
      [accountId, initialBalance],
    );

    const t0 = performance.now();
    const nowMs = () => Math.round(performance.now() - t0);

    const workerPromises = Array.from({ length: workers }, (_, idx) => {
      const workerNum = idx + 1;
      return (async () => {
        const startMs = nowMs();
        const opResult = await strategyFn(
          activePool,
          accountId,
          withdrawAmount,
          thinkTimeMs,
          maxRetries,
        );
        const endMs = nowMs();

        return {
          workerNum,
          startMs,
          endMs,
          ...opResult,
        };
      })();
    });

    const monitorPromise = (async () => {
      const monitor = await activePool.connect();
      try {
        await sleep(Math.max(25, Math.min(thinkTimeMs + 20, 180)));
        const { rows } = await monitor.query(
          `SELECT pid, locktype, relation::regclass::text AS table_name, mode, granted
           FROM pg_locks
           WHERE pid <> pg_backend_pid()
             AND (relation = 'accounts'::regclass OR locktype IN ('transactionid', 'tuple'))
           ORDER BY granted ASC, pid ASC, locktype ASC
           LIMIT 30`,
        );
        return rows;
      } finally {
        monitor.release();
      }
    })();

    const [workerResults, pgLocksSnapshot] = await Promise.all([
      Promise.all(workerPromises),
      monitorPromise,
    ]);

    const totalDurationMs = nowMs();

    const { rows: finalRows } = await activePool.query(
      "SELECT balance, version FROM accounts WHERE id = $1",
      [accountId],
    );
    const actualBalance = Number(finalRows[0]?.balance ?? 0);
    const finalVersion = Number(finalRows[0]?.version ?? 1);

    const approvedCount = workerResults.filter((w) => w.success).length;
    const conflictCount = workerResults.filter((w) => w.conflict).length;
    const rejectedCount = workerResults.filter((w) => !w.success && !w.conflict).length;
    const totalRetries = workerResults.reduce((acc, w) => acc + (w.retries ?? 0), 0);

    const maxPossibleWithdrawals = Math.floor(initialBalance / withdrawAmount);
    const expectedApproved = Math.min(workers, maxPossibleWithdrawals);
    const expectedBalance = Number(
      (initialBalance - expectedApproved * withdrawAmount).toFixed(2),
    );
    const expectedIfAllApprovedApplied = Number(
      (initialBalance - approvedCount * withdrawAmount).toFixed(2),
    );

    const hasAnomaly =
      Math.abs(actualBalance - expectedBalance) > 0.001 ||
      actualBalance < 0 ||
      approvedCount !== expectedApproved;

    return {
      strategy,
      initialBalance,
      withdrawAmount,
      workers,
      thinkTimeMs,
      totalDurationMs,
      actualBalance,
      finalVersion,
      expectedBalance,
      expectedApproved,
      expectedIfAllApprovedApplied,
      approvedCount,
      rejectedCount,
      conflictCount,
      totalRetries,
      hasAnomaly,
      workerResults,
      pgLocksSnapshot,
    };
  } finally {
    if (ownsPool) {
      await activePool.end();
    }
  }
}

const postgres_account = {
  sendInitialAccount,
  runBenchmarks,
  runScenario,
  runNoLockDebit,
  runPessimisticDebit,
  runOptimisticDebit,
  runAtomicDebit,
  simulateConcurrentWithdrawals,
  proveOptimisticLockSerialization,
  provePessimisticLockSerialization,
};

export default postgres_account;
