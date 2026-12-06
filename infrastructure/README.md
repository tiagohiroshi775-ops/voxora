# Voxora 1.6.0 · infraestrutura

Base de comparação: `df33a6da3762cac3b2996e8ef834cd2e1254e80e` em `voxora-1.6-social`.

## Administração e proteção de dados

Acesse `/admin` após entrar no Voxora. Configure `VOXORA_ADMIN_USER_IDS` com os UUIDs dos operadores, separados por vírgula. A lista é lida no servidor no início do processo. A conta precisa ter 2FA ativo e a sessão precisa ter sido emitida após uma autenticação com segundo fator. Uma sessão anterior precisa fazer login novamente após ativar o 2FA. Revogar a sessão ou desativar o 2FA remove o acesso. As rotas do painel, seu JavaScript e a API rejeitam sessões comuns no servidor.

O painel mostra agregados do estado real do processo. Usuários online são contas com SSE válido, chamadas são canais de voz ocupados e câmera e tela são sinalizações ativas dos participantes. O servidor de sinalização não observa o tráfego RTP entre navegadores. A CPU é a média de uso do processo no último intervalo de cerca de cinco segundos, com um núcleo equivalente a 100%. RSS e heap são do processo Node. Latência e erros contam respostas concluídas nas rotas da API e administração desde o início do processo. A latência é do servidor HTTP e usa limites superiores de faixas. O painel também conta respostas 4xx, erros 5xx e requisições interrompidas. SSE bem-sucedido tem uma contagem própria de conexões ativas.

Os dados administrativos não incluem nomes, e-mails, IDs de contas, cookies, endereços IP, segredos de banco, credenciais TURN ou conteúdo de mensagens. O painel e a API retornam `Cache-Control: no-store`. Fotos de perfil novas são decodificadas e regravadas sem metadados, com limite de pixels. Anexos continuam exigindo autorização por conversa ou canal.

### Evidência de backup

Após a migração 002, o operador pode usar o comando abaixo em um job que já disponha de `DATABASE_URL` e `VOXORA_BACKUP_KEY` por injeção de segredos:

```sh
node security/backup.cjs create "$ARQUIVO_DE_BACKUP" --record-status
```

O comando gera o backup criptografado, lê o arquivo gravado, verifica sua integridade autenticada e registra a data da verificação no PostgreSQL. O painel apresenta verificação recente, anterior a 36 horas, consulta indisponível ou sem registro. O indicador atesta a leitura do arquivo criado pelo job. A publicação externa, a retenção e os exercícios de restauração exigem evidências próprias. Jobs que não informarem `--record-status` não publicam amostra.

O ensaio `node qa/backup-roundtrip.cjs` usa dois schemas descartáveis em um PostgreSQL local, uma chave gerada para a execução e dados sintéticos. O schema de destino recebe o estado lógico e os blobs de imagens em uma transação. O servidor é iniciado no destino para reconstruir as projeções e verificar o acesso pelos endpoints reais. O exercício deve acompanhar mudanças no formato de backup e nas migrações. As sessões são invalidadas na restauração. A operação precisa preservar a chave TOTP original por um canal separado do backup. A restauração lógica depende de um PostgreSQL disponível e de acesso à chave de backup. Retenção externa, recuperação da chave, PITR e RPO/RTO da implantação exigem exercícios próprios.

## Persistência e limites

O histórico social no PostgreSQL usa cursor exclusivo e índice composto `(conversation, seq)`. A migração 002 preenche a tabela a partir do histórico legado em transação. O JSONB continua sendo a fonte de compatibilidade para o backup, o estado e o modo arquivo. Mensagem, anexo e revisões relacionadas são persistidos na mesma transação. Em exclusão de conta, a projeção de mensagens é anonimizada na mesma transação que o estado. A paginação continua a devolver mensagens em ordem decrescente, com o mesmo contrato de cursor. Reaplique a migração em um schema novo após importar um backup lógico para reconstruir a projeção.

Quotas padrão de 50 MiB por usuário e 250 MiB por grupo. `VOXORA_USER_IMAGE_BYTES` e `VOXORA_GROUP_IMAGE_BYTES` aceitam números inteiros em bytes. A quota por usuário inclui avatar e anexos que publicou. A quota de grupo inclui anexos dos seus canais ou da conversa social em grupo. O cálculo usa o tamanho do arquivo processado e é reconstituído das referências persistentes a cada partida. Um upload que exceda a quota retorna 413 antes de alterar o histórico. A substituição do avatar, a expiração de mensagens na janela do canal e a exclusão do canal liberam a quota correspondente. Mensagens compartilhadas permanecem no histórico após exclusão da conta com autoria anonimizada. Imagens órfãs herdadas, sem referência no estado, ainda requerem auditoria antes de uma coleta em lote.

Por processo, há até 128 requisições de API/admin em andamento, 4 operações de derivação de senha e 4 processamentos de imagens. Também há limites por usuário e por operação, prazo para cabeçalhos e corpo, limites de sockets, teto global de 512 streams SSE e teto de 12 por conta. Os 429 para limites de janela incluem `Retry-After`. Há uma política de CPU e cache para imagens e um único heartbeat SSE. O broadcast reusa índices de presença e participantes e agrega atualizações em intervalos curtos. Clientes atrasados guardam o estado mais recente e são encerrados quando a escrita fica bloqueada ou a fila ultrapassa o limite aplicado ao tráfego acumulado. As chaves de limites e as sessões expiradas são descartadas periodicamente ou durante gravações. Controles por IP usam o endereço do socket. Em um proxy compartilhado, os limites de login por IP podem agregar tráfego de vários usuários.

O navegador deixa o EventSource recuperar interrupções transitórias. Se o navegador encerrar o stream após uma rejeição HTTP, o cliente verifica a sessão e tenta abrir um novo stream com intervalos crescentes, até 15 segundos. Se a sessão tiver sido revogada, a interface volta para o login. Em uma chamada ativa, o cliente mantém as trilhas locais desativadas até restabelecer a conexão e confirmar a entrada no canal.

`TURN_SHARED_SECRET` com `TURN_URL` possibilita emissão de credenciais temporárias compatíveis com coturn por uma hora. A chave fica no servidor. O modo existente com `TURN_USERNAME` e `TURN_CREDENTIAL` continua disponível para instalações que dependem de credenciais estáticas. A rota exige sessão e tem limite próprio.

## Escalabilidade horizontal

O PostgreSQL usa um pool limitado e um lock consultivo de sessão por schema. Execute o escritor com uma conexão PostgreSQL direta ou um pool compatível com estado de sessão. Um pool em modo de transação pode quebrar a semântica do lock. A segunda instância que tenta servir o mesmo schema é recusada. A verificação de revisão protege gravações concorrentes no documento legado. Se a conexão que mantém o lock falhar, o processo fica indisponível e encerra as conexões SSE.

Presença, sinalização, limites e métricas continuam locais ao processo. Antes de operar com réplicas ativas, migre sessões e gravações do documento legado para transações de entidades, publique eventos confirmados com outbox e entrega idempotente, compartilhe presença com expiração e distribua sinalização e limites. Use contadores atômicos de quota no PostgreSQL nessa etapa. Colete telemetria e compare o consumo do pool por réplica. Afinidade de sessão pode ajudar na transição, mas sessões em réplicas diferentes ainda precisam de sinalização entre elas.

### Avaliação de componentes

| Componente | Aplicação ao Voxora | Sinal para avançar e custo operacional |
| --- | --- | --- |
| Redis | Presença com TTL, limites distribuídos e distribuição de eventos entre réplicas. Pub/Sub perde mensagens durante reconexões, então o histórico confirmado precisa de PostgreSQL e recuperação por cursor ou de uma fila durável. | Medir tráfego de fanout e necessidade de consistência entre réplicas. Haverá operação de mais um serviço, memória e alta disponibilidade. |
| CDN | Recursos estáticos públicos com versão no URL. Mídia privada exige URLs curtas assinadas ou checagem de autorização na borda e política de cache separada. | Medir volume de estáticos e latência por região. Evitar cache compartilhado para painel, API, SSE e imagens com autorização por sessão. O ganho depende de hit rate, volume e egress. |
| TURN | Relay para pares WebRTC sem caminho ICE direto, com credenciais temporárias, quotas e métricas de uso. coturn é uma opção autogerida. | Medir falhas ICE e proporção de candidatos relay por rede. O custo predominante é banda e egress. Dimensionar UDP e fallback TCP/TLS. |
| LiveKit | SFU com SDKs e sinalização de mídia. Reduz o upload de cada participante em chamadas maiores e acelera a integração de câmera e tela com simulcast. | Comparar perda, RTT, bitrate, CPU das salas e egress com a malha atual. A opção autogerida exige operação dos nós de mídia e, em topologia distribuída, Redis. |
| mediasoup | SFU de baixo nível com controle fino de transporte e encaminhamento. Permite manter o protocolo da aplicação e integrar a topologia de salas aos fluxos existentes. | Medir carga por worker, encaminhamento entre workers e recuperação após falha. Exige mais engenharia de sinalização e operação do ciclo de vida da mídia. |

A avaliação foi arquitetural. Nenhum desses componentes foi contratado, provisionado ou avaliado com tráfego externo.

### Dimensionamento e orçamento

O blueprint versionado declara uma instância Render no plano gratuito. O ensaio de carga usou 2 vCPUs compartilhadas entre servidor, banco e gerador. A capacidade e o preço da implantação dependem do plano, região, armazenamento, tráfego e retenção contratados. Para comparar planos, some o custo mensal da instância HTTP, PostgreSQL, backups externos e observabilidade. Acrescente egress de SSE, imagens e mídia. Um stream relayed de 1 Mb/s durante uma hora transfere cerca de 0,45 GB em cada direção. Multiplique pelo bitrate médio medido, horas de uso e número de fluxos por direção para estimar o egress de TURN ou SFU. Confirme a tarifação por região e a fração real de conexões relay antes de contratar.

Priorize uma réplica com margem para os picos observados e monitore p95, respostas 503, saturação do pool, fila de gravação, desconexões SSE e uso de memória. Se o gargalo for a persistência, reduza a dependência do documento JSONB antes de distribuir o escritor. Se a carga de mídia crescer, meça perda de pacotes, RTT, bitrate e CPU em dispositivos reais para decidir entre reforçar TURN e adotar uma SFU.

## Execução isolada

O teste de carga usa Linux para amostrar CPU e RSS via `/proc`. Forneça somente um PostgreSQL descartável em loopback, com banco e usuário `voxora_test`. O executor cria um schema aleatório, usa dados sintéticos e remove seu schema no final. O servidor filho recebe um ambiente construído explicitamente e escuta somente em loopback, inclusive ao executar a revisão anterior. O argumento opcional após `--` é o caminho para o `server.js` de uma cópia local da base, com dependências instaladas.

```sh
VOXORA_INFRA_TEST_DATABASE_URL="$URL_PG_QA_LOCAL" \
VOXORA_SOCIAL_TEST_DATABASE_URL="$URL_PG_QA_LOCAL" npm test
VOXORA_INFRA_TEST_DATABASE_URL="$URL_PG_QA_LOCAL" npm run test:load
VOXORA_INFRA_TEST_DATABASE_URL="$URL_PG_QA_LOCAL" npm run test:load -- /caminho/da/base/server.js
```

Os resultados medidos e as condições estão em [resultados de carga](LOAD.md).
