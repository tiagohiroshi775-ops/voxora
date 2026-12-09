# Voxora 1.6.0 · candidata a lançamento

A branch `codex/voxora-1.6.0-release` reaplica sobre `main` os commits da candidata `31e49bf` da [issue #4](https://github.com/tiagohiroshi775-ops/voxora/issues/4). A árvore reconciliada era idêntica à da candidata antes dos ajustes de release. Use o SHA do PR final para conferir o CI. Consulte o [procedimento de deploy e rollback](deploy-1.6.0.md) antes da mudança em produção.

## Notas da versão

- Chamadas com recuperação de mídia e reconexão, recuperação de microfone mediante ação do usuário, controles de câmera e aceite por espectador para câmera e tela. O player mostra a resolução e os FPS recebidos quando o navegador disponibiliza a medição.
- Conversas privadas e em grupo, amizades, presença, imagens vinculadas às permissões de cada conversa ou canal e personalização visual de servidores e conversas.
- Sons distintos para toques e mensagens com o app ativo, preferências de áudio e navegação adaptada a telas estreitas. A instalação móvel é PWA via HTTPS. As etapas e restrições de cada plataforma estão descritas no [README](../README.md#instalação-móvel-pwa).
- Painel administrativo protegido por 2FA, limites por processo e de uploads, paginação social indexada no PostgreSQL, tentativas de reconexão SSE com espera crescente e ensaio de backup criptografado com restauração em schema descartável. [Infraestrutura](../infrastructure/README.md)

## Revisões de origem

| Frente | Revisão auditada |
| --- | --- |
| Chamadas | `voxora-1.6-calls` · `c657b013e26cc4636eb9466bc040ad5fbcbcec88` |
| Social | `voxora-1.6-social` · `df33a6da3762cac3b2996e8ef834cd2e1254e80e` |
| Segurança | `voxora-1.6-security` · `25cefcd6c2dd9a7505a987a51282129ca32211c4` |
| Interface | `voxora-1.6-interface` · `8104416522777842449ecacca9d1deec527ed29e` |
| Infraestrutura | `voxora-1.6-infrastructure` · `352eaffc239ecd0ddfdf023b806d5640bf396e27` |
| Revisão de infraestrutura | `codex/voxora-1.6-infrastructure` · `310c6c6ad2d76e0077f0943552a5b2332d93749b` |
| Sons e mobile | `codex/voxora-1.6-sounds-mobile` · `96d0f41c50765ed2f8ff060c66efbf5b288718d9` |

## Checklist de regressão e aprovação

Registre o SHA, o ambiente, o resultado e o link de cada execução no PR final. Use contas sintéticas e ambiente isolado.

- [ ] Testes unitários, API e integração em modo arquivo e PostgreSQL. Conferir autenticação, 2FA, revogação de sessões, permissões administrativas, autorização de conversas e anexos, quotas, paginador e migração de dados existentes.
- [ ] Auditorias das dependências web e desktop. Confirmar instalação limpa com os arquivos de lock e avaliar os alertas que afetam o escopo distribuído.
- [ ] Chromium com mensagens diretas, em grupo e em canais, imagens, autorização de download, presença, sons, telas estreitas e retorno após interrupção ou rejeição SSE. Repetir os fluxos de mídia com aceite explícito, câmera e tela com quadros visíveis, controles por espectador e recuperação após perda de conexão.
- [ ] Electron no Windows, instalador NSIS x64, instalação limpa e desinstalação. Registrar hash SHA-256 e estado da assinatura. Antes da distribuição, aprovar a assinatura ou a distribuição do artefato sem assinatura, conforme o canal escolhido.
- [ ] Android com Chrome e iPhone ou iPad com Safari. Instalar e reabrir pelo ícone, validar teclado e rotação, permissões concedidas e negadas, página offline, sons em primeiro plano e retorno após suspensão. Registrar o que câmera, visualização de tela e captura de tela efetivamente suportam.
- [ ] Dois dispositivos físicos em redes distintas, por exemplo Wi-Fi e rede móvel. Testar ligação atendida e recusada, áudio bidirecional, câmera, aceite e término da transmissão, troca e retorno de rede e ausência de tela preta. Cobrir mensagens, imagens, presença e notificações entre os mesmos pares. Registrar dispositivos, versões, rota ICE e, quando disponível, resolução, FPS e perda. Usar dados sintéticos e omitir endereços privados.
- [ ] Ensaiar backup e restauração, incluindo a abertura do servidor restaurado, validação de imagens autorizadas e rejeição de sessões antigas. Executar também o ensaio de retorno de versão abaixo.
- [ ] Resolver falhas bloqueantes, registrar limitações aceitas e obter revisão do PR final e autorização explícita do proprietário para qualquer merge ou deploy.

## Limites de capacidade e mídia

A execução isolada registrou 35.009 respostas HTTP 200 com 24 streams SSE sem queda. No ensaio de gravações duráveis com aproximadamente 25 mil mensagens, 24 trabalhadores entregaram 5,65 respostas 200/s, com p95 de 4,29 s. O documento JSONB continua sendo regravado e limita a vazão. Use as medições para dimensionar o ambiente de validação e monitore latência de gravação, uso de memória, pool do PostgreSQL e 503. O cenário HTTP/SSE em loopback estabelece uma referência local de sinalização. Capacidade de mídia, estabilidade em redes reais e concorrência de produção exigem medições próprias. [Resultados de carga](../infrastructure/LOAD.md)

Os controles de 2160p e 144 FPS configuram limites do transmissor. A resolução e a taxa efetivas dependem da fonte de captura, navegador, encoder, dispositivo, rede e espectador. Registre resolução e FPS decodificados, duração da amostra, configuração usada e condições da rede antes de anunciar qualidade máxima. Valide resolução e quadros em cenários separados e documente qualquer combinação que for medida.

## Ensaio de retorno de versão

1. Em QA isolado, registre o SHA e o artefato da versão anterior, a versão e o schema do PostgreSQL, a revisão dos dados e o mecanismo de distribuição. Use a mesma família de configuração que será ativada, com segredos próprios do ambiente.
2. Antes de iniciar a candidata, gere um backup separado, criptografado e verificado, com a revisão anterior. Armazene o arquivo e as chaves de backup e de TOTP por canais separados. Confirme retenção, acesso e recuperação das chaves. Teste a restauração num banco ou schema novo, com a versão anterior, e registre a idade do backup e o tempo gasto até recuperar o serviço.
3. Inicialize a candidata em outra cópia de QA, confira a migração e inclua novas mensagens e anexos sintéticos. Se migração, mídia, privacidade ou gravação falhar, simule pausar novos acessos e preservar a cópia posterior. Volte ao artefato anterior apontando para a cópia prévia restaurada. Teste saúde, autenticação, 2FA, histórico, imagens e chamadas. Sessões anteriores ao backup exigirão novo login.
4. Registre o que seria perdido entre o backup prévio e a volta de versão. Se houver dados posteriores, preserve-os para reconciliação em ambiente isolado. O procedimento de retorno em produção e a decisão sobre a janela de perda exigem autorização do proprietário.

O ensaio `node qa/backup-roundtrip.cjs`, com `BACKUP_TEST_DATABASE_URL` no PostgreSQL descartável em loopback, verifica a restauração lógica da própria candidata. O ensaio de retorno usa também o artefato da revisão anterior e mede a perda e o tempo de recuperação. [Procedimento de infraestrutura](../infrastructure/README.md#evidência-de-backup)
