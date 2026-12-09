# Voxora 1.6.0 · publicação e retorno de versão

Em 9 de dezembro, o Render servia o commit `3f84d6c932dd8b5ceec3003e6127c1d3d9a53ffc`, deploy `dep-dc5o9c17lnhs73cnik40`. O serviço `voxora` tinha uma instância, branch `main`, deploy automático a cada commit, build `npm install`, start `npm start` e verificação HTTP de saúde sem caminho configurado. O `render.yaml` propõe `/healthz`. Confira novamente o estado efetivo do serviço e o artefato anterior antes da janela.

## Antes de autorizar

1. Registre o SHA da release, os resultados de CI desse SHA, a revisão do PR e o deploy anterior recuperável. Confirme o banco, o schema, a conexão PostgreSQL direta ou compatível com sessão, uma instância e o caminho de saúde. Preserve a configuração vigente e mantenha os valores secretos fora do PR e dos logs.
2. Execute o ensaio de recuperação no PostgreSQL isolado. Confirme que um backup autenticado pode ser recuperado com a chave de backup e que a chave de TOTP original funciona com o estado restaurado. Confirme armazenamento, retenção externa, acesso e recuperação independente das chaves. Registre os limites de perda de dados e de tempo de retorno acordados.
3. Obtenha autorização explícita antes de desativar o deploy automático no Render. Verifique que a alteração está em vigor antes de qualquer merge na `main`. Merge, alterações do serviço e deploy manual exigem autorização do proprietário.

## Janela de manutenção autorizada

1. Pause novos acessos e gravações. Confirme que o escritor anterior saiu e que o schema de destino está livre. Um deploy com sobreposição de instâncias pode colidir com o lock PostgreSQL do Voxora mesmo quando a escala configurada é de uma instância. Uma versão anterior ao lock também pode concorrer por gravações. Planeje a interrupção e ensaie o método de troca com a configuração habilitada para esse serviço.
2. Gere o backup pré-corte, valide a revisão e a integridade do arquivo e confirme que a cópia protegida e as chaves podem ser recuperadas. Preserve o banco anterior para retorno. Inicie o deploy manual do SHA autorizado, acompanhe o identificador de deploy até o estado ativo e confira o SHA efetivamente publicado.
3. Valide `/healthz`, migrações, login com 2FA, permissões, histórico, imagens, SSE e chamadas com as contas de verificação. Reabra o acesso após os fluxos críticos aprovados. Registre a decisão sobre reativar o deploy automático.

## Retorno de versão

1. Se houver falha bloqueante, pause acessos e preserve a cópia pós-corte para reconciliação. Restaure o backup pré-corte em banco ou schema separado, cheque a revisão dos dados e use a chave TOTP correspondente. O rollback do artefato Render não reverte migrações nem restaura dados.
2. Com autorização do proprietário, aponte o artefato anterior para a cópia restaurada e confirme novamente que existe um único escritor. Valide `/healthz`, login com TOTP, histórico, imagens, permissões e chamadas. Sessões removidas no backup exigem novo login.
3. Registre o tempo até recuperar o serviço, a janela de dados a reconciliar e o estado do deploy automático. Preserve a cópia pós-corte até concluir a reconciliação.

O ensaio sintético no PostgreSQL descartável cobriu a atualização da referência 1.5 `8756a79`, a atualização do SHA efetivamente publicado `3f84d6c` e o retorno separado à versão anterior. Foram verificadas contas, permissões, histórico e TOTP. A evidência cobre dados e chaves sintéticos. O armazenamento externo, a recuperação das chaves operacionais e o procedimento de troca no Render ainda precisam de validação no ambiente autorizado. [Checklist da release](release-1.6.0.md)
