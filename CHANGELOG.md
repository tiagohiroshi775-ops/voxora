# Changelog

## 1.6.1

- Uma chamada ativa por conta. Uma entrada manual em outro dispositivo transfere a chamada e avisa o dispositivo anterior. Reconexões e requisições atrasadas de chamadas substituídas são rejeitadas.
- Navegação móvel com alvos de toque maiores. Chats, perfis, chamadas e configurações foram ajustados para telas estreitas e para a orientação horizontal.
- Perfis pelo nome ou avatar em chats e listas. O menu de ações contextuais funciona por clique direito ou toque prolongado, com ações condicionadas à relação e ao acesso do usuário.
- Controles locais de volume, silenciamento e visualização da câmera ou transmissão por participante. O usuário também mantém os ajustes existentes de microfone e pitch.
- Conexões com presença, amizades, solicitações e bloqueios em uma lista simplificada. O envio de imagens usa um ícone com rótulo acessível.
- Ícones funcionais padronizados com Lucide. O pacote web, os arquivos de lock e o instalador Windows passam para 1.6.1.

### Atualização

- A atualização mantém o formato dos dados da versão anterior. A posse da chamada é controlada no servidor e mantida durante reconexões da mesma sessão de mídia. Se a aplicação pedir uma atualização para entrar na chamada, recarregue a página.
- A PWA usa os recursos web versionados. A instalação do Windows é validada no CI com um instalador de revisão sem assinatura. O atualizador agora valida o nome do publicador no arquivo de configuração e aceita apenas versões estáveis assinadas pelo publicador configurado.
