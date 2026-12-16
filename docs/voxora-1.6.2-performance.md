# Voxora 1.6.2 — Performance Update (desenvolvimento)
Base: release v1.6.1 e main 756bff18760473adca0150c58f869211bf327620.
Branch isolada; não modificar produção, backups, credenciais ou política de atualização assinada.

## Entrega inicial
- Controle automático por CPU e banda, com degraus 1080p → 720p → 480p → 360p; duas amostras consecutivas de pressão para reduzir e cinco saudáveis para subir um nível.
- FPS explícito continua sendo teto; 4K/144 FPS continuam disponíveis em modo manual. Não garantem FPS real.
- Não sobrepor coleta de estatísticas por participante. Mostrar FPS decodificado, descartes e congelamentos por amostra quando o navegador disponibiliza counters. Sem telemetria externa.

## Próximas frentes
1. Medir baseline em Windows/Chromium: captura, encode/decode, consumo CPU/GPU/RAM, bitrate, jitter, RTT, congelamentos, FPS real e 1% lows do jogo; teste A/B com Voxora desligada, assistindo e transmitindo.
2. Modos de captura Eco, Equilibrado, Alta qualidade e Personalizado; limitar captura na origem quando escolhido, priorizar hardware via APIs padrão e evitar conversões/cópias desnecessárias. Nunca forçar codec sem capacidade negociada; manter VP8/H.264/AV1 conforme suporte e experimentos.
3. Otimizar renderização, pausa de previews duplicados em fullscreen e transferência de mídia com consentimento. Medir separadamente captura, encoding, rede, decoding e apresentação.
4. Avaliar custo de múltiplos espectadores (topologia P2P atual): medir antes de propor SFU. Sem nova infraestrutura paga sem aprovação.
5. Validar CS2 com e sem FACEIT AC em ambiente autorizado. Usar somente captura de tela/janela oferecida pelo sistema e Electron/Chromium, sem injeção, hooks de jogo, drivers extras ou contorno de anticheat. Não prometer compatibilidade sem teste e política oficial.
6. Testar 720p60/1080p60, 1080p120/144 e 4K separadamente, sob boa rede, CPU/GPU saturada e perda de pacotes; coletar p50/p95 e comparar com 1.6.1. Metas iniciais: 1080p60 próximo de 60 FPS em hardware apto; queda de FPS do jogo abaixo de 5% como objetivo de benchmark, não garantia. Sem regressões de voz, áudio de transmissão, recuperação, segurança, mobile e instalador.
7. Somente ao aprovar CI e testes manuais: incrementar versões e lockfiles, gerar candidato Windows, validar checksum e assinatura quando disponível, manter download manual separado da atualização automática assinada. Release e deploy só depois de autorização/validação.

## Testes desta frente
Unitários da histerese e métricas; sintaxe JS. Suite completa/loopback real e testes em Windows físico ainda necessários.
