# Carga isolada · Voxora 1.6.0

Medição de 2 de dezembro de 2026. Revisão base `df33a6da3762cac3b2996e8ef834cd2e1254e80e` contra a implementação da branch `voxora-1.6-infrastructure`.

## Ambiente e cenário

- Node.js 24.22.3 e PostgreSQL 16.16 em contêiner local. Gerador, aplicação e banco compartilharam o ambiente Linux de QA com cota de 2 CPUs e 8 GiB. As métricas de CPU e RSS da tabela incluem somente o processo Node do servidor.
- Loopback, schemas descartáveis distintos e dados sintéticos. O cenário tinha 512 contas, 25.000 mensagens no histórico, 24 consumidores SSE e 4 canais de voz ocupados.
- Seis estágios consecutivos de aproximadamente 8 segundos por revisão. Cada trabalhador fez até 10 requisições por segundo, aguardando a resposta anterior. Aproximadamente 11 de cada 12 requisições leram páginas de até 40 mensagens por cursor. As restantes alteraram status da chamada, gerando snapshots aos consumidores SSE. O cenário exercita o plano de controle HTTP/SSE. Ele exclui fluxos RTP, uploads em massa, latência de WAN e testes de longa duração.

## Resultados

| Trabalhadores | Base 200/s | Branch 200/s | Branch HTTP 200 | Branch HTTP 503 | p95 base / branch (ms) | p99 base / branch (ms) | CPU base / branch (%) | Pico RSS base / branch (MiB) | Tráfego SSE base / branch (MiB) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 4 | 39,70 | 39,77 | 321 | 0 | 8,21 / 8,25 | 12,89 / 15,62 | 5,94 / 7,93 | 105,5 / 105,4 | 37,4 / 37,4 |
| 16 | 158,60 | 158,66 | 1.284 | 0 | 7,72 / 9,86 | 12,90 / 18,15 | 15,93 / 20,51 | 135,2 / 110,0 | 148,3 / 148,3 |
| 32 | 317,03 | 317,05 | 2.565 | 0 | 8,55 / 14,56 | 13,74 / 23,07 | 26,19 / 36,71 | 137,6 / 141,5 | 296,6 / 295,2 |
| 64 | 632,41 | 632,91 | 5.125 | 0 | 15,48 / 16,30 | 27,25 / 22,40 | 50,75 / 47,79 | 141,5 / 145,0 | 591,8 / 343,7 |
| 128 | 1.124,44 | 1.078,69 | 8.736 | 0 | 172,60 / 161,00 | 270,21 / 261,95 | 97,29 / 77,79 | 212,0 / 206,1 | 1.051,9 / 328,4 |
| 192 | 1.489,10 | 1.102,48 | 8.930 | 3.894 | 210,70 / 171,59 | 249,86 / 210,49 | 98,71 / 80,37 | 213,2 / 208,9 | 1.394,2 / 314,6 |

Latências são medidas do cliente local, da requisição até consumir o corpo. A linha de 192 trabalhadores agrega as respostas 200 e 503 no cálculo. O teste observou zero erros de transporte, zero respostas 4xx e zero desconexões SSE nas duas revisões. A base respondeu 200 em todos os estágios.

## Capacidade e gargalos observados

- **Maior patamar medido sem erros na branch** foi 1.078,69 respostas HTTP 200/s, com 128 trabalhadores e 24 conexões SSE. Foram 104,73 ms de p50, 161,00 ms de p95 e 261,95 ms de p99.
- **Admissão sob sobrecarga.** Com 192 trabalhadores, 30,4% das requisições receberam 503. O teto de 128 requisições em curso limitou o crescimento do trabalho pendente. A vazão útil ficou próxima do estágio anterior.
- **Fanout de snapshots.** Aos 128 trabalhadores, a branch usou 19,50 pontos percentuais a menos de CPU no processo e enviou cerca de 69% menos bytes SSE. O pico de RSS caiu de 212,0 para 206,1 MiB nesse estágio. A base ainda obteve maior vazão útil em 128 e 192 trabalhadores.
- **Consulta indexada.** Em `EXPLAIN (ANALYZE, BUFFERS)`, a página no meio das 25.000 linhas retornou 41 linhas, incluindo a usada para detectar a próxima página. O PostgreSQL fez uma varredura reversa de `voxora_social_messages_pkey`, com cinco blocos em cache, zero leituras de disco e tempo de execução de 0,106 ms.
- **Custo das leituras sob carga.** A consulta PostgreSQL acrescenta uma ida ao banco onde a base podia paginar um array em memória. Entre 4 e 32 trabalhadores, a branch teve maior p95 e uso de CPU do Node. A carga combinada não isolou a contribuição de cada etapa dessa diferença.
- **Limite arquitetural restante.** As escritas duráveis ainda serializam o documento JSONB legado. O teste misto alterou flags de voz em memória e não quantificou o gargalo de gravações duráveis, a capacidade WebRTC ou a capacidade de uma implantação com várias réplicas.

## Reexecução da etapa 5 · 6 de dezembro de 2026

Repetição do mesmo cenário na branch de revisão, baseada em `352eaff`, com Node 24.22.3, PostgreSQL embutido 16.16, 2 vCPUs e limite de 8 GiB. O processo do servidor, PostgreSQL e o gerador compartilharam a máquina. Foram observados os seguintes resultados em uma única execução.

| Trabalhadores | HTTP 200/s | p95 (ms) | p99 (ms) | CPU Node (%) | Pico RSS (MiB) | SSE (MiB) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 4 | 39,80 | 2,32 | 5,78 | 5,07 | 103,6 | 37,4 |
| 16 | 158,52 | 5,38 | 12,82 | 13,11 | 108,9 | 148,3 |
| 32 | 317,22 | 5,75 | 11,14 | 20,87 | 139,9 | 296,6 |
| 64 | 634,18 | 10,00 | 15,39 | 29,89 | 142,8 | 345,1 |
| 128 | 1.268,04 | 11,53 | 18,05 | 45,69 | 149,2 | 415,8 |
| 192 | 1.905,29 | 14,90 | 37,28 | 55,06 | 150,1 | 425,5 |

As 35.009 requisições retornaram HTTP 200 e nenhuma das 24 conexões SSE caiu. O PostgreSQL retornou a página em 0,073 ms com cinco blocos em cache e zero leituras de disco, por varredura reversa de `voxora_social_messages_pkey`. O ambiente desta execução sustentou a maior carga oferecida pelo teste sem alcançar o limite de admissão. A diferença em relação à medição histórica indica que o patamar depende do ambiente. Esses números medem o cenário e o processo Node locais. A qualidade e a capacidade de mídia e o comportamento em redes reais continuam pendentes.

### Rajadas de gravações duráveis

`npm run test:load -- --writes` usa o mesmo PostgreSQL descartável. Cada etapa envia 48 mensagens de texto reais pela API, com contas sintéticas distintas, sem conexões SSE. A projeção SQL e o histórico JSONB são comparados com todas as respostas confirmadas. Os 288 envios retornaram HTTP 200 e a revisão avançou exatamente 48 vezes em cada etapa.

| Histórico no início | Trabalhadores | HTTP 200/s | p95 (ms) | Pico RSS (MiB) | WAL da etapa (MiB) |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1.000 | 1 | 50,95 | 26,52 | 84,8 | 10,4 |
| 1.048 | 8 | 65,45 | 135,54 | 104,5 | 10,6 |
| 1.096 | 24 | 66,38 | 368,68 | 140,0 | 10,8 |
| 25.000 | 1 | 5,74 | 188,74 | 205,2 | 116,5 |
| 25.048 | 8 | 5,38 | 1.898,78 | 241,3 | 116,8 |
| 25.096 | 24 | 5,65 | 4.288,42 | 303,1 | 117,0 |

Com 25 mil mensagens, a concorrência aumentou a espera e a memória sem aumentar a vazão. O avanço do WAL mede o volume gerado no cluster descartável, incluindo a atualização do documento legado e da projeção. Ele informa o dimensionamento de I/O, replicação e retenção. Antes de aumentar o volume esperado, meça o p95 de envio e a fila de gravação em uma carga representativa. A migração para gravações por entidade precisa preservar a atomicidade de mensagens, anexos e projeções e passar no ensaio de restauração.
