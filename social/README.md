# API social da Voxora

As rotas usam a sessão HTTP existente pelo cookie `voxora`. O prefixo é
`/api/social` e os POSTs usam JSON, exceto o envio de imagem. Erros retornam
`{error}`. Em recursos privados, um ID fora do escopo do usuário retorna 404.
Uma operação proibida em um recurso acessível retorna 403 e exceder a taxa
retorna 429.

## Usuários e amizades

| Método e rota | Entrada | Resposta |
| --- | --- | --- |
| `GET /users?q=bru` | Prefixo do username, 2 a 24 caracteres | `{users: [{id, username, name, online}]}`, até 20 resultados |
| `GET /relationships` | — | `{relationships: [{from, to, status, user}], blocks: [userId]}` |
| `POST /relationships` | `{user, action}` | `{ok: true}` |
| `GET /presence` | — | `{visibility}` |
| `POST /presence` | `{visibility}` | `{visibility}` |

Ações disponíveis em `relationships`: `request`, `accept`, `decline`,
`cancel`, `remove`, `block` e `unblock`. `accept` e `decline` exigem o
destinatário. `cancel` exige o remetente. Um bloqueio remove o vínculo ou a
solicitação pendente, exclui o par da pesquisa mútua e suspende o acesso à
conversa direta nos dois sentidos. Desbloquear libera o histórico. Para voltar
a enviar mensagens diretas, é preciso restabelecer a amizade.

A presença decorre de uma conexão SSE autenticada e ativa. `servers`, o
padrão, permite visibilidade a amigos e membros de um servidor em comum.
`friends` limita a amigos, `everyone` permite a usuários autenticados e
`hidden` oculta a presença geral. Bloqueios prevalecem. A lista de
participantes de uma chamada em andamento continua disponível aos membros
autorizados do canal.

## Conversas e notificações

| Método e rota | Entrada | Resposta |
| --- | --- | --- |
| `GET /conversations` | — | `{conversations}`, da última atividade para a mais antiga |
| `POST /conversations` | `{kind, participants, title?}` | `{conversation}` |
| `GET /conversations/:id` | — | `{conversation}` |
| `GET /conversations/:id/messages` | `?before=seq&limit=50` (limite de 1 a 100) | `{messages, nextBefore}`, da mais nova para a mais antiga |
| `POST /conversations/:id/messages` | `{text}`, até 2.000 caracteres | `{message}` |
| `POST /conversations/:id/read` | `{through: seq}` | `{lastRead}` |
| `POST /conversations/:id/leave` | `{}` (apenas grupos) | `{ok: true}` |
| `GET /notifications` | — | `{notifications: [{conversation, seq, id, time}]}`, até 50 notificações privadas não lidas |

`conversation` tem `id`, `kind`, `title`, `participants`, `lastRead`,
`unread` e `lastMessage`. Em uma criação, `participants` contém somente
os IDs convidados. Use `kind: "direct"` com um amigo ou `kind: "group"`
com 2 a 19 amigos e um título de 2 a 60 caracteres. O backend mantém uma
única conversa direta por par. A composição de um grupo privado é definida
na criação e participantes podem sair. Se dois membros se bloquearem, os
envios entre o grupo e os envolvidos ficam sujeitos à autorização por
bloqueio. Membros ativos mantêm acesso ao histórico compartilhado do grupo.

Uma mensagem tem `id`, `seq`, `user`, `name`, `text`, `time` em
milissegundos desde o Unix Epoch e, se houver, `attachment`. A sequência é
local à conversa. Envie `nextBefore` como `before` para carregar a próxima
página. `null` indica o fim. O cursor de leitura por participante avança
monotonicamente e o backend calcula os não lidos usando esse cursor.

Abra o SSE existente em `/api/events?client=<id único da aba>`:

- `social-message` entrega `{conversation, message}` aos participantes com acesso.
- `social-notification` entrega `{conversation, seq, id}` aos destinatários conectados.
- `social-refresh` sinaliza mudanças de amizades, presença, conversas ou leitura.
- O evento `message-notice` dos canais inclui os envios de imagem.

Após reconectar, consulte conversas, histórico e notificações para recuperar
o que aconteceu enquanto a conexão estava fechada. Use o ID da mensagem para
combinar a resposta do POST com o evento SSE correspondente.

## Imagens

| Método e rota | Entrada | Resposta |
| --- | --- | --- |
| `POST /conversations/:id/image` | Bytes e `Content-Type` da imagem | `{message}` |
| `POST /channel-image?group=<id>&channel=<id>` | Bytes e `Content-Type` da imagem de canal de texto | `{message}` |
| `GET /images/:id` | Cookie de sessão | Bytes e tipo da imagem |

Os quatro tipos aceitos são `image/png`, `image/jpeg`, `image/webp` e
`image/gif`. Envie os bytes diretamente como corpo. A mensagem de imagem traz
`text: ""` e `attachment: {id, mime, size, url}`. O download usa a URL do anexo
e verifica a autorização atual da conversa ou do canal.

O limite é 5 MiB na entrada e na saída, 4.096 pixels por dimensão de cada
quadro, 120 quadros e 16 milhões de pixels no total. O backend decodifica e
recodifica a imagem, remove metadados e limita concorrência, tempo de leitura
e taxa de uploads. GIFs animados permanecem animados. Downloads têm cache
privado desativado e tipo MIME fixado pelo servidor.

## Banco e testes

Ao iniciar com `DATABASE_URL`, o servidor executa a migração aditiva
`migrations/001-social-images.sql`. O histórico privado e os cursores usam
o estado JSONB versionado em `voxora_state`. Os binários ficam em
`voxora_images`, no PostgreSQL, e são gravados na mesma transação que a
mensagem. A arquitetura do backend usa uma única instância. Sem
`DATABASE_URL`, o modo de desenvolvimento usa o arquivo local de estado.

O backup criptografado inclui a lista opcional `images` com `id`, `scope`,
`mime` e `bytes` em Base64, obtida na mesma transação de leitura que o estado.
A restauração manual precisa reconstituir o estado e essas linhas do backup.

Execute `npm test` para a suíte local. Para repetir o teste social em
PostgreSQL, use um banco descartável em loopback:

```sh
VOXORA_SOCIAL_TEST_DATABASE_URL=postgresql://usuario:senha@127.0.0.1:5432/voxora_test \
  node --test tests/social.test.js
```

## Aparência de servidores e grupos privados

`POST /artwork/:type/:id/:slot` recebe bytes da imagem no mesmo formato de
`/channel-image`. Use `type=server` ou `type=conversation` (somente grupos
privados) e `slot=icon` ou `slot=banner`. Para remover, use `?remove=1` com
corpo JSON `{}`. A resposta é `{artwork}`, com referências no mesmo formato
dos anexos. O estado do servidor e a representação da conversa incluem
`artwork` quando personalizada.

A escrita exige o proprietário persistente do servidor ou do grupo privado.
O criador de um novo grupo privado é seu proprietário. Para transferir,
envie `POST /conversations/:id/owner` com `{user}`. Somente o proprietário
pode transferir para outro integrante ativo e precisa fazê-lo antes de sair
de um grupo com outros integrantes. Se a conta do proprietário for excluída,
ou se o grupo for anterior ao registro de propriedade, todos os integrantes
ativos devem indicar a mesma pessoa nessa rota. A entrada ou saída de um
integrante invalida as indicações pendentes. As imagens usam o download
autenticado existente e só ficam disponíveis a membros com acesso atual.
Troca e remoção descartam a referência anterior e seus bytes na mesma
operação de persistência. A arte ocupa a quota do servidor ou grupo e a de
quem a enviou. A troca libera o tamanho da arte anterior. A quota do
grupo continua contando o arquivo após a transferência da propriedade.
