# Voxora 1.6 — Seu espaço, sua voz.

Login e cadastro por usuário único e senha, sem e-mail. Nome de exibição e foto são editáveis no perfil. Sessões são mantidas por cookie HttpOnly de até 400 dias, renovado ao retornar; logout, exclusão, limpeza de cookies ou troca de senha em outro dispositivo podem exigir login. Não há recuperação de senha por e-mail.

## Produção no Render

Configure `DATABASE_URL` como variável secreta do serviço, com uma conexão PostgreSQL válida (ex.: Neon com sslmode=require). Nunca publique credenciais. Use uma única instância. O backend cria a tabela `voxora_state`, armazena contas, grupos, canais, mensagens (até 500 por canal), sessões e avatares em JSONB, e aguarda a confirmação das gravações. Em produção no Render, a inicialização falha sem banco configurado. Não use banco gratuito com data de expiração. O plano gratuito de hospedagem pode dormir, mas os grupos permanecem no banco. Configure backups e acompanhe as cotas e termos do provedor. Não há garantia de retenção eterna.

Dados locais existentes, se ainda acessíveis na primeira inicialização e se o banco estiver vazio, são importados; os usuários antigos recebem identificadores derivados do e-mail, com sufixos para conflitos. Dados já apagados do disco efêmero não podem ser recuperados por essa mudança. A exclusão da conta exige a senha; grupos permanecem e a propriedade é transferida ao próximo membro (ou ao primeiro convidado futuro). Mensagens antigas são anonimizadas.

## Local

Node.js 20.9+: `npm install`, `npm test`, `npm start` e http://localhost:3000. Sem DATABASE_URL, dados locais ficam em data/db.json. Mantenha essa pasta privada e faça backups. Para testar PostgreSQL, use um banco isolado e não dados reais.

## Voz

WebRTC, limite de seis participantes por sala, STUN e TURN opcional via `TURN_URL`, `TURN_USERNAME` e `TURN_CREDENTIAL`. `TURN_URL` aceita URLs `turn:` e `turns:` separadas por vírgula para oferecer mais de um transporte. Compartilhamento simultâneo por todos os membros. HTTPS necessário fora de localhost. Push-to-Talk funciona com página em foco. Mídia real exige testes em navegadores.


## Instalação móvel (PWA)
Abra o endereço HTTPS em um navegador compatível. No Android, use **Instalar Voxora** quando o Chrome oferecer a instalação ou procure **Instalar aplicativo** no menu do navegador. No iPhone e iPad, abra o endereço no Safari e escolha **Compartilhar → Adicionar à Tela de Início**. A distribuição móvel é por PWA. O service worker exibe uma página offline e mantém contas, mensagens e respostas da API fora do cache. Chats e chamadas precisam de conexão.

Autorize câmera e microfone no navegador quando for usar esses recursos. Toques e alertas dependem de interação com o Voxora e das permissões e configurações de áudio do aparelho. As preferências são ajustadas em **Configurações → Sons**. A entrega de som com o app encerrado ou suspenso depende do sistema. Em navegadores que oferecem captura de tela, o Voxora abre o seletor do sistema. Em mobile, valide a visualização de transmissões e use um desktop compatível para iniciar captura quando a opção estiver indisponível.

`npm run test:mobile` cobre controles, layouts estreitos e a página offline em Chromium emulado. O prompt do sistema, instalação e reabertura a partir da tela inicial, permissões, áudio e suspensão exigem testes em Android/Chrome e iOS/Safari físicos.

## Backup automático
O workflow exige secrets DATABASE_URL e VOXORA_BACKUP_KEY no GitHub Actions. Nunca coloque credenciais no repositório. Backups AES-256-GCM sem sessões, verificados após criação, armazenados como artefatos criptografados por 30 dias. A execução agendada só ocorre na branch padrão. Não restaure sobre produção; teste em banco isolado. Confirme execução e integridade antes de considerar o backup ativo.

## Testes isolados

Execute `npm ci --ignore-scripts` e `npm test` na raiz. Após instalar o Chromium do Playwright com `npx playwright install --with-deps chromium`, execute `npm run test:browser`, `npm run test:calls`, `npm run test:social-browser`, `npm run test:sounds` e `npm run test:mobile`. Para repetir a recepção WebRTC no teste móvel, use `VOXORA_QA_MOBILE_REAL_MEDIA=1`. Use `VOXORA_TEST_CHROMIUM` para indicar um Chromium local compatível.

Para o desktop, use `npm run test:desktop` com as dependências do [Electron](desktop/README.md) instaladas. Navegador e Electron usam portas livres em loopback. Para repetir o backup e a restauração em PostgreSQL descartável, consulte [infraestrutura](infrastructure/README.md). O checklist da candidata está nas [notas da 1.6.0](docs/release-1.6.0.md).


## API social da Voxora 1.6

Consulte [o contrato das rotas sociais](social/README.md) para integrar pesquisa, amizades,
presença, conversas privadas e upload de imagens.
