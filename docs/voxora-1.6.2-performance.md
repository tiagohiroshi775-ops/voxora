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

## Captura e diagnóstico nesta branch

Em Voz e microfone, o modo vale para a próxima captura. Automático começa em 60 FPS e ajusta a taxa a cada 2 s pelo maior pedido ativo (30 sem espectadores). Gamer limita a origem a 720p60 e cada envio a 2,5 Mb/s. Qualidade pede até 4K/144. Os limites individuais do espectador continuam valendo. A negociação de codecs e a aceleração ficam a cargo do Chromium. Passe o mouse sobre AO VIVO na prévia local para consultar estatísticas por envio. No receptor, o menu mostra também jitter e estimativa de FPS exibidos quando disponíveis.

### Comparação exploratória

Na raiz, execute VOXORA_TEST_CHROMIUM=/usr/bin/chromium node qa/stream-codec.cjs com base, auto ou gamer como argumento para isolar uma configuração. Uma amostra de 5 s por perfil em Linux, Chromium sem janela, canvas animado e WebCodecs VP8. Base reproduz os limites de captura da tag v1.6.1. O teste descarta entradas com três quadros na fila. Latência média da entrada do encoder à saída do decoder.

| Perfil | Fonte | FPS capturados / decodificados | kb/s | ms | Descartes na fila |
|---|---|---|---|---|---|
| Base | 1600×900 | 56,8 / 53,0 | 137 | 27,1 | 19 |
| Automático inicial | 1600×900 | 55,8 / 55,0 | 148 | 21,3 | 4 |
| Gamer | 1280×720 | 55,6 / 55,6 | 102 | 11,4 | 0 |

Amostras curtas, conteúdo simples e resoluções diferentes. Sem inferência de ganho no aplicativo. O teste exclui captura do SO, WebRTC, rede e jogo. A política de UDP do Chromium gerenciado impediu o loopback sem servidores ICE. Validar a matriz física acima, incluindo recursos por processo, retomada após tela cheia, mudança de FPS com dois espectadores e aceleração efetiva.
