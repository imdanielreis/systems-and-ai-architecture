# ADR-004 · Escolha da política de limitação

**Proposta · 31/12/2026** · [Método](../01-distributed-systems-benchmark/rate-limiter/README.pt-BR.md) · [Rodadas](../01-distributed-systems-benchmark/rate-limiter/docs/benchmarks/all.json)

## Contexto

A frase “três por dez segundos” pode exigir uma janela móvel estrita, permitir rajadas com reposição contínua ou admitir uma aproximação. O consumo de memória depende do histórico que precisamos preservar.

## Decisão proposta

Use o Log para um teto móvel estrito por chave no processo. Use o Bucket quando o contrato definir capacidade de rajada e recarga. Aceite o Counter somente quando o produto tolerar tanto recusas extras quanto aprovações excedentes. O servidor demonstra essa última política, sem garantia global entre réplicas.

## Evidência e consequências

Com cinco pedidos em 0 ou 900 ms e outros cinco em 1.500 ms, o Log aceitou cinco ou zero no segundo grupo. O Counter aceitou dois nos dois casos. Com cem eventos por chave, as medianas de heap foram 1.319 B e 168 B respectivamente. Essas medições locais não dimensionam um serviço distribuído.

Reavaliar quando mudar a distribuição de tráfego, a cardinalidade ou a exigência de precisão. Antes de distribuir, definir identidade, coordenação atômica, teto de chaves e comportamento em falhas de armazenamento.
