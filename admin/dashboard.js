'use strict';

const status = document.querySelector('#status');
const target = document.querySelector('#metrics');
const refresh = document.querySelector('#refresh');
const number = new Intl.NumberFormat('pt-BR', {maximumFractionDigits:1});
const date = new Intl.DateTimeFormat('pt-BR', {dateStyle:'short', timeStyle:'medium'});
const quantity = (value, unit = '') => value == null ? 'Aguardando amostra' :
  (typeof value === 'number' ? number.format(value) : value) + unit;
const mib = value => quantity(value / 1024 / 1024, ' MiB');

async function update() {
  refresh.disabled = true;
  try {
    const response = await fetch('/api/admin/metrics', {cache:'no-store'});
    if (!response.ok) throw new Error(response.status === 403 || response.status === 401 ?
      'Acesso administrativo negado.' : 'Métricas indisponíveis.');
    const {users, realtime, process, backups, observedAt} = await response.json();
    const backupLabels = {unknown:'Sem verificação registrada', unavailable:'Consulta indisponível',
      verified:'Verificação registrada', stale:'Verificação há mais de 36 horas'};
    const rows = [
      ['Usuários cadastrados', quantity(users.registered)], ['Usuários online', quantity(users.online)],
      ['Conexões SSE', quantity(realtime.connections)], ['Chamadas ativas', quantity(realtime.calls)],
      ['Participantes em chamadas', quantity(realtime.participants)],
      ['Compartilhamentos de tela sinalizados', quantity(realtime.screens)],
      ['Câmeras sinalizadas', quantity(realtime.cameras)], ['CPU do processo (100% = 1 núcleo)', quantity(process.cpuPercent, '%')],
      ['RAM residente', mib(process.rssBytes)], ['Heap em uso', mib(process.heapUsedBytes)],
      ['Latência HTTP p50 / p95 / p99 (limites dos intervalos)',
        Object.values(process.latencyUpperBoundMs).map(value => quantity(value, ' ms')).join(' / ')],
      ['Atraso do event loop p95', quantity(process.eventLoopP95Ms, ' ms')],
      ['Respostas HTTP concluídas', quantity(process.requests)], ['Erros HTTP 5xx', quantity(process.errors5xx)],
      ['Respostas HTTP 4xx', quantity(process.rejected4xx)], ['Conexões interrompidas', quantity(process.aborted)],
      ['Backup', backupLabels[backups.status]],
      ['Última verificação do backup', backups.verifiedAt ? date.format(new Date(backups.verifiedAt)) : 'Sem registro'],
    ];
    target.replaceChildren(...rows.map(([label, value]) => {
      const card = document.createElement('div');
      const term = document.createElement('dt');
      const detail = document.createElement('dd');
      term.textContent = label;
      detail.textContent = value;
      card.append(term, detail);
      return card;
    }));
    status.textContent = 'Amostra de ' + date.format(new Date(observedAt)) + '. Contadores desde o início do processo.';
  } catch (error) {
    target.replaceChildren();
    status.textContent = error.message;
  } finally {
    refresh.disabled = false;
  }
}
refresh.addEventListener('click', update);
update();
