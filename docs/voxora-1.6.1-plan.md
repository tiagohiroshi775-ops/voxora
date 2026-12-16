# Voxora 1.6.1

Base: main (1.6.0). Não publicar nem alterar produção nesta etapa.

## Mobile
- Áreas de toque de pelo menos 44×44 CSS px, espaçamento, navegação fluida, safe areas e teclado virtual; preservar desktop. Evitar overflow horizontal e controles encobertos.
## Conexões e mensagens
- Remover aba Online e filtro Apenas não lidas, sem remover presença, amizades, solicitações, bloqueios ou contadores.
- Substituir texto Imagem por ícone acessível (image-plus), em DMs, grupos e canais onde aplicável; preservar upload. Usar padrão visual existente; referência https://lucide.dev/icons/ e https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced.html.
## Chamadas
- Uma sessão ativa por conta, globalmente. Última entrada autorizada vence, inclusive em outro dispositivo ou canal. Aplicar no servidor de forma atômica; invalidar sessão de mídia anterior, notificar cliente, liberar tracks e conexões. Rejeitar sinalização e reconexão de sessões obsoletas. Saída atrasada não pode encerrar a sessão nova. Não desconectar login ou mensagens do dispositivo anterior. Testar concorrência, reconexão e troca de canal.
## Perfis
- Nome/avatar clicáveis em chats, DMs, grupos e membros. Perfil com identidade Voxora. Menu contextual por clique direito, toque prolongado e alternativa acessível por botão. Ações: perfil, mensagem, chamada, amizade, convite, bloqueio; volume, silenciar e vídeo local quando aplicáveis. Respeitar permissões e privacidade; não mostrar ações inoperantes. Fechar por Escape, toque externo e botão acessível.
## Entrega
- Testes focados mobile, social e chamadas, incluindo duas sessões simultâneas. Sem mudanças destrutivas de banco. Não fazer merge/deploy sem autorização. PWA deve receber atualização sem reinstalação; verificar cache. Instalador nativo é separado. Registrar alterações, resultados e pendências.
