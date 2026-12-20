export function pix(from, to, reais) {
  return { from, to, cents: reais * 100 };
}

const pair = [pix(2, 1, 50), pix(1, 2, 10)];
export const stress = [
  pix(1, 2, 60),
  pix(2, 3, 70),
  pix(3, 1, 80),
  pix(1, 3, 90),
  pix(2, 1, 50),
];
const basic = { strategy: "basic", ordered: false, requests: pair, sync: true };
const conditional = { strategy: "conditional", requests: stress };
const separate = { strategy: "separate", requests: stress };
const single = { strategy: "single", requests: stress };
const overdraft = { ...single, requests: [pix(1, 2, 150)] };

export const scenarios = {
  "1A": {
    ...basic,
    title: "O ciclo entre Alice e Bruno",
    expectCycleError: true,
  },
  "1B": {
    ...basic,
    title: "Mesmos Pix em ordem de ID",
    ordered: true,
    sync: false,
  },
  "1C": {
    ...basic,
    title: "Sem retry",
    maxRetries: 0,
    expected: "DEADLOCK_EXHAUSTED",
  },
  "2A": {
    ...conditional,
    title: "UPDATE condicional sem ordenar",
    ordered: false,
  },
  "2B": { ...conditional, title: "UPDATE condicional ordenado" },
  "2C": {
    ...conditional,
    title: "Cinco Pix sem retry",
    ordered: false,
    maxRetries: 0,
    expected: "DEADLOCK_EXHAUSTED",
  },
  "3A": {
    ...separate,
    title: "Dois SELECT FOR UPDATE sem ordenar",
    ordered: false,
  },
  "3B": { ...separate, title: "Dois SELECT FOR UPDATE ordenados" },
  "4A": { ...single, title: "Uma consulta ordenada e validação antecipada" },
  "4B": {
    ...single,
    title: "Uma consulta ordenada e só CHECK",
    skipAppBalanceCheck: true,
  },
  "4C": {
    ...overdraft,
    title: "R$ 150 com só R$ 100 e CHECK",
    skipAppBalanceCheck: true,
    expected: "CHECK_VIOLATION",
  },
  "4D": {
    ...overdraft,
    title: "Mesmo Pix com validação antecipada",
    expected: "INSUFFICIENT_FUNDS",
  },
  "5A": {
    ...basic,
    title: "Karla espera fora do ciclo",
    observer: true,
    expectCycleError: true,
  },
  "5B": {
    ...single,
    title: "Dois pares independentes",
    count: 4,
    sync: true,
    requests: [pix(1, 2, 10), pix(3, 4, 10)],
  },
  "6A": {
    ...basic,
    title: "Timeout antes da verificação",
    lockTimeoutMs: 300,
    expected: "LOCK_TIMEOUT",
    maxRetries: 0,
  },
  "6B": {
    ...basic,
    title: "Timeout depois da verificação",
    lockTimeoutMs: 4000,
    expected: "DEADLOCK_EXHAUSTED",
    maxRetries: 0,
  },
  "7A": {
    ...single,
    title: "Oito Pix para a mesma conta",
    count: 16,
    requests: Array.from({ length: 8 }, (_, i) => pix(i + 2, 1, 10)),
  },
  "7B": {
    ...single,
    title: "Oito pares independentes",
    count: 16,
    requests: Array.from({ length: 8 }, (_, i) =>
      pix(2 * i + 1, 2 * i + 2, 10),
    ),
  },
};
