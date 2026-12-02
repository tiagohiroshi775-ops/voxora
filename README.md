# Voxora 1.3 — Seu espaço, sua voz.

Login e cadastro por usuário único e senha, sem e-mail. Nome de exibição e foto são editáveis no perfil. Sessões são mantidas por cookie HttpOnly de até 400 dias, renovado ao retornar; logout, exclusão, limpeza de cookies ou troca de senha em outro dispositivo podem exigir login. Não há recuperação de senha por e-mail.

## Produção no Render

Configure `DATABASE_URL` como variável secreta do serviço, com uma conexão PostgreSQL válida (ex.: Neon com sslmode=require). Nunca publique credenciais. Use uma única instância. O backend cria a tabela `voxora_state`, armazena contas, grupos, canais, mensagens (até 500 por canal), sessões e avatares em JSONB, e aguarda a confirmação das gravações. Em produção no Render, a inicialização falha sem banco configurado. Não use banco gratuito com data de expiração. O plano gratuito de hospedagem pode dormir, mas os grupos permanecem no banco. Configure backups e acompanhe as cotas e termos do provedor. Não há garantia de retenção eterna.

Dados locais existentes, se ainda acessíveis na primeira inicialização e se o banco estiver vazio, são importados; os usuários antigos recebem identificadores derivados do e-mail, com sufixos para conflitos. Dados já apagados do disco efêmero não podem ser recuperados por essa mudança. A exclusão da conta exige a senha; grupos permanecem e a propriedade é transferida ao próximo membro (ou ao primeiro convidado futuro). Mensagens antigas são anonimizadas.

## Local

Node.js 20+: `npm install`, `npm test`, `npm start` e http://localhost:3000. Sem DATABASE_URL, dados locais ficam em data/db.json. Mantenha essa pasta privada e faça backups. Para testar PostgreSQL, use um banco isolado e não dados reais.

## Voz

WebRTC, limite de seis participantes por sala, STUN e TURN opcional via TURN_URL, TURN_USERNAME, TURN_CREDENTIAL. Compartilhamento simultâneo por todos os membros. HTTPS necessário fora de localhost. Push-to-Talk funciona com página em foco. Mídia real exige testes em navegadores.


## Instalação móvel (PWA)
Use o endereço HTTPS: botão Instalar Voxora (Android/Chrome/Edge) ou Compartilhar → Adicionar à Tela de Início (iPhone/Safari). O service worker não guarda contas, mensagens nem respostas da API. Conexão necessária; suporte a chamadas em segundo plano e compartilhamento de tela depende do sistema e navegador. Não é APK nem publicação em loja.

## Backup automático
O workflow exige secrets DATABASE_URL e VOXORA_BACKUP_KEY no GitHub Actions. Nunca coloque credenciais no repositório. Backups AES-256-GCM sem sessões, verificados após criação, armazenados como artefatos criptografados por 30 dias. A execução agendada só ocorre na branch padrão. Não restaure sobre produção; teste em banco isolado. Confirme execução e integridade antes de considerar o backup ativo.

### Testes isolados

- Na raiz, execute `npm ci --ignore-scripts` e `npm test`. As auditorias completas são `npm audit` na raiz e em `desktop/`, após instalar as respectivas dependências.
- Para navegador, execute `npx --no-install playwright install --with-deps chromium` em Linux e depois `npm run test:browser`. Em uma rede restrita, o download também precisa alcançar os destinos de redirecionamento do CDN. Se houver um Chromium local compatível, informe o caminho em `VOXORA_TEST_CHROMIUM`. Use `DEBUG=pw:browser` para registrar a saída do navegador e o sinal de encerramento.
- Para a paridade Electron no Windows, instale as dependências e o binário conforme o README do desktop e execute `npm run test:desktop` a partir da raiz. O workflow gera e calcula o SHA-256 do instalador NSIS depois dos testes. O empacotamento usa `--publish never`.
- Navegador, Electron e backup usam uma porta livre em loopback por padrão. Defina `VOXORA_TEST_PORT` entre 1 e 65535 para escolher a porta, ou use `0` para seleção automática. Use portas automáticas ao rodar suítes em paralelo.
- Para backup/restauração, use uma instância PostgreSQL descartável em `127.0.0.1`, com base vazia e usuário `voxora_test` autorizado a criar outra base. Configure `BACKUP_TEST_DATABASE_URL` e execute `node qa/backup-roundtrip.cjs`. O teste cadastra dados fictícios, restaura o backup em uma segunda base e verifica login, grupo e invalidação da sessão anterior. Descarte a instância de origem após o teste.
- O teste de mídia do navegador usa conexões WebRTC locais sem STUN/TURN externo. As verificações de fala, áudio de entrada, câmera, compartilhamento, resolução e FPS continuam na suíte. Compare falhas com a frente de chamadas usando a versão do navegador, a etapa e as estatísticas RTP registradas pela suíte.
