import "./raft-simulator.js";

export function mount(container) {
  const css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = new URL("./raft-simulator.css", import.meta.url).href;
  document.head.append(css);

  container.innerHTML = `
    <details class="card raft-guide" open>
      <summary>Como usar · funciona sem PostgreSQL</summary>
      <p>Use <b>Play</b> para deixar o tempo correr ou avance e volte um tick por vez.
      Clique num balcão para desligar ou religar. O botão ↺ reinicia o cenário.</p>
      <ol>
        <li><b>Eleição.</b> Avance até alguém juntar 3 votos. Ligue <b>Split Vote</b> e veja pra onde foi o quinto voto.</li>
        <li><b>Replicação.</b> Deposite R$ 100 em N1. Avance até confirmar e saque R$ 80 duas vezes. Confira o motivo da segunda recusa.</li>
        <li><b>Partição 2|3.</b> Espere N3 virar líder. Saque R$ 80 em N3 e R$ 50 em N1. Avance e veja qual saque ficou em rascunho (*).</li>
        <li><b>Ver extrato.</b> Antes de religar a rede, consulte N1 em <b>Local</b> e depois em <b>ReadIndex</b>. Avance até receber a resposta. Por que só a primeira leitura mostra R$ 100?</li>
        <li><b>Curar rede.</b> Use o botão ao lado de Ver extrato e avance até os cinco saldos chegarem a R$ 20. A aba <b>4. Cura</b> abre um cenário pronto.</li>
      </ol>
    </details>
    <div class="raft-sim" data-theme="dark" data-raft-simulator data-preset="election_happy_path"></div>
  `;

  const cleanups = window.__raftSimCleanups;
  const previous = new Set(cleanups);
  window.mountRaftSimulator(container.querySelector(".raft-sim"));
  const own = [...window.__raftSimCleanups].filter(fn => !previous.has(fn));
  return () => {
    for (const cleanup of own) {
      cleanup();
      window.__raftSimCleanups.delete(cleanup);
    }
    css.remove();
    container.replaceChildren();
  };
}
