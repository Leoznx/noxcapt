// ===== AUTH CHECK =====
if(localStorage.getItem('nox_auth')!=='true'){window.location.href='login.html';}
document.getElementById('displayUser').textContent=localStorage.getItem('nox_user')||'Admin';
document.getElementById('logoutBtn').onclick=()=>{localStorage.removeItem('nox_auth');localStorage.removeItem('nox_user');window.location.href='login.html';};

// ===== DATA (empty – real data comes from backend/coletor) =====
function loadImoveis(){
  const stored=localStorage.getItem('nox_imoveis');
  return stored?JSON.parse(stored):[];
}
function saveImoveis(){localStorage.setItem('nox_imoveis',JSON.stringify(imoveis));}
let imoveis=loadImoveis();

function loadContatos(){
  const stored=localStorage.getItem('nox_contatos');
  return stored?JSON.parse(stored):[];
}
function saveContatos(){localStorage.setItem('nox_contatos',JSON.stringify(contatos));}
let contatos=loadContatos();

// ===== NAVIGATION =====
const pages=['dashboard','imoveis','crm','coletor','iptu'];
const titles={dashboard:'Dashboard',imoveis:'Imóveis Coletados',crm:'CRM de Contatos',coletor:'Coletor CTMGeo',iptu:'Coleta IPTU/CND'};

function navigate(page){
  pages.forEach(p=>{
    document.getElementById('page-'+p).classList.toggle('active',p===page);
    document.getElementById('nav-'+p).classList.toggle('active',p===page);
  });
  document.getElementById('pageTitle').textContent=titles[page];
  if(page==='dashboard' || page==='imoveis'){
    loadImoveisFromBackend().then(()=>{
      if(page==='dashboard')renderDashboard();
      if(page==='imoveis'){populateFilters();renderImoveis();}
    });
  }
  if(page==='crm')renderCRM();
  document.getElementById('sidebar').classList.remove('open');
}

document.querySelectorAll('.nav-item[data-page]').forEach(el=>{
  el.addEventListener('click',e=>{e.preventDefault();navigate(el.dataset.page);});
});
document.getElementById('mobileToggle').onclick=()=>document.getElementById('sidebar').classList.toggle('open');

// ===== CLOCK =====
function updateClock(){
  const n=new Date();
  document.getElementById('currentDateTime').textContent=n.toLocaleDateString('pt-BR')+' '+n.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'});
}
updateClock();setInterval(updateClock,30000);

// ===== TOAST =====
function toast(msg,type='success'){
  const t=document.createElement('div');t.className='toast toast-'+type;t.textContent=msg;
  document.body.appendChild(t);setTimeout(()=>t.remove(),3000);
}

// ===== DASHBOARD =====
function renderDashboard(){
  const total=imoveis.length;
  if(total===0){
    document.getElementById('statsGrid').innerHTML=`
      <div class="stat-card"><div class="stat-label">Total de Imóveis</div><div class="stat-value">0</div><div class="stat-sub">Nenhum imóvel coletado</div></div>
      <div class="stat-card"><div class="stat-label">Terrenos</div><div class="stat-value">0</div></div>
      <div class="stat-card"><div class="stat-label">Residenciais</div><div class="stat-value">0</div></div>
      <div class="stat-card"><div class="stat-label">Bairros</div><div class="stat-value">0</div></div>
      <div class="stat-card"><div class="stat-label">Tipos Distintos</div><div class="stat-value">0</div></div>
      <div class="stat-card"><div class="stat-label">Última Coleta</div><div class="stat-value" style="font-size:1.2rem">--</div></div>`;
    document.getElementById('chartsArea').innerHTML=`
      <div class="chart-card" style="grid-column:1/-1">
        <div class="empty-state">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 21h18"/><path d="M5 21V7l8-4v18"/><path d="M19 21V11l-6-4"/></svg>
          <p>Nenhum imóvel coletado ainda.<br>Use o <strong>Coletor CTMGeo</strong> para iniciar a captação.</p>
        </div>
      </div>`;
    return;
  }

  const byBairro={},byTipo={};
  let terrenos=0,residenciais=0,lastDate='';
  imoveis.forEach(im=>{
    byBairro[im.bairro]=(byBairro[im.bairro]||0)+1;
    byTipo[im.tipo]=(byTipo[im.tipo]||0)+1;
    if(im.tipo==='Terreno')terrenos++;
    if(im.tipo==='Casa'||im.tipo==='Apartamento')residenciais++;
    if(im.coletado_em>lastDate)lastDate=im.coletado_em;
  });

  document.getElementById('statsGrid').innerHTML=`
    <div class="stat-card"><div class="stat-label">Total de Imóveis</div><div class="stat-value">${total}</div></div>
    <div class="stat-card"><div class="stat-label">Terrenos</div><div class="stat-value">${terrenos}</div></div>
    <div class="stat-card"><div class="stat-label">Residenciais</div><div class="stat-value">${residenciais}</div></div>
    <div class="stat-card"><div class="stat-label">Bairros</div><div class="stat-value">${Object.keys(byBairro).length}</div></div>
    <div class="stat-card"><div class="stat-label">Tipos Distintos</div><div class="stat-value">${Object.keys(byTipo).length}</div></div>
    <div class="stat-card"><div class="stat-label">Última Coleta</div><div class="stat-value" style="font-size:1.2rem">${lastDate||'--'}</div></div>`;

  const maxB=Math.max(...Object.values(byBairro));
  const maxT=Math.max(...Object.values(byTipo));
  let bairroHtml=Object.entries(byBairro).sort((a,b)=>b[1]-a[1]).map(([k,v])=>`<div class="bar-item"><span class="bar-label">${k}</span><div class="bar-track"><div class="bar-fill" style="width:${v/maxB*100}%"><span class="bar-value">${v}</span></div></div></div>`).join('');
  let tipoHtml=Object.entries(byTipo).sort((a,b)=>b[1]-a[1]).map(([k,v])=>`<div class="bar-item"><span class="bar-label">${k}</span><div class="bar-track"><div class="bar-fill" style="width:${v/maxT*100}%"><span class="bar-value">${v}</span></div></div></div>`).join('');

  document.getElementById('chartsArea').innerHTML=`
    <div class="chart-card"><h3>Por Bairro</h3><div class="bar-chart">${bairroHtml}</div></div>
    <div class="chart-card"><h3>Por Tipo</h3><div class="bar-chart">${tipoHtml}</div></div>`;
}

// ===== IMÓVEIS =====
function badgeClass(s){
  const m={'Regular':'badge-regular','Irregular':'badge-irregular','Em análise':'badge-analise','Pendente':'badge-pendente'};
  return m[s]||'badge-pendente';
}

function populateFilters(){
  const bs=[...new Set(imoveis.map(i=>i.bairro))].sort();
  const ts=[...new Set(imoveis.map(i=>i.tipo))].sort();
  const ss=[...new Set(imoveis.map(i=>i.status))].sort();
  const bSel=document.getElementById('filterBairro'),tSel=document.getElementById('filterTipo'),sSel=document.getElementById('filterStatus');
  // Clear existing options except first
  [bSel,tSel,sSel].forEach(sel=>{while(sel.options.length>1)sel.remove(1);});
  bs.forEach(b=>{const o=document.createElement('option');o.value=b;o.textContent=b;bSel.appendChild(o);});
  ts.forEach(t=>{const o=document.createElement('option');o.value=t;o.textContent=t;tSel.appendChild(o);});
  ss.forEach(s=>{const o=document.createElement('option');o.value=s;o.textContent=s;sSel.appendChild(o);});
}
populateFilters();

function getFilteredImoveis(){
  const fi=document.getElementById('filterInscricao').value.toLowerCase();
  const fm=document.getElementById('filterMatricula').value.toLowerCase();
  const fb=document.getElementById('filterBairro').value;
  const ft=document.getElementById('filterTipo').value;
  const fs=document.getElementById('filterStatus').value;
  const fr=document.getElementById('filterRua').value.toLowerCase();
  return imoveis.filter(i=>{
    if(fi&&!i.inscricao.toLowerCase().includes(fi))return false;
    if(fm&&!i.matricula.toLowerCase().includes(fm))return false;
    if(fb&&i.bairro!==fb)return false;
    if(ft&&i.tipo!==ft)return false;
    if(fs&&i.status!==fs)return false;
    if(fr&&!i.logradouro.toLowerCase().includes(fr))return false;
    return true;
  });
}

function renderImoveis(){
  const filtered=getFilteredImoveis();
  const tbody=document.getElementById('imoveisBody');
  if(filtered.length===0){
    tbody.innerHTML=`<tr><td colspan="15" style="text-align:center;padding:3rem;color:var(--gray-500)">Nenhum imóvel coletado. Use o Coletor CTMGeo para iniciar.</td></tr>`;
    document.getElementById('imoveisCount').textContent='0 imóveis';
    return;
  }
  tbody.innerHTML=filtered.map(i=>`<tr>
    <td><span class="clickable" onclick="openFicha(${i.id})">${i.inscricao}</span></td>
    <td>${i.logradouro}</td><td>${i.numero}</td>
    <td>${i.bairro}</td><td>${i.cidade}</td><td>${i.tipo}</td>
    <td>${i.bloco || '–'}</td><td>${i.unidade || '–'}</td>
    <td>${i.area_terreno} m²</td><td>${i.area_construida} m²</td>
    <td>${i.quadra || '–'}</td><td>${i.lote || '–'}</td>
    <td><span class="badge ${badgeClass(i.status)}">${i.status}</span></td>
    <td>${i.coletado_em}</td>
    <td>
      <button class="btn btn-outline" style="padding:0.2rem 0.5rem;font-size:0.75rem;border-color:var(--red);color:var(--red);" onclick="deleteImovel('${i.inscricao}')">Excluir</button>
    </td>
  </tr>`).join('');
  document.getElementById('imoveisCount').textContent=`${filtered.length} de ${imoveis.length} imóveis`;
}

async function deleteImovel(inscricao) {
  if (!confirm(`Tem certeza que deseja excluir o imóvel ${inscricao}?`)) return;
  const res = await apiCall('DELETE', '/api/imoveis/' + encodeURIComponent(inscricao));
  if (res && res.ok) {
    toast('Imóvel excluído!', 'success');
    await loadImoveisFromBackend();
    pollStatus(); // Update Coletor table if active
  } else {
    toast('Erro ao excluir imóvel.', 'error');
  }
}

document.getElementById('btnDeleteAllImoveis')?.addEventListener('click', async () => {
  if (!confirm('ATENÇÃO: Tem certeza absoluta que deseja EXCLUIR TODOS OS IMÓVEIS do banco de dados? Esta ação não pode ser desfeita.')) return;
  const res = await apiCall('DELETE', '/api/imoveis/all');
  if (res && res.ok) {
    toast(`Sucesso: ${res.count} imóveis excluídos!`, 'success');
    await loadImoveisFromBackend();
    pollStatus();
  } else {
    toast('Erro ao excluir imóveis.', 'error');
  }
});

document.querySelectorAll('#imoveisFilters input, #imoveisFilters select').forEach(el=>{
  el.addEventListener('input',renderImoveis);
});

// ===== CSV EXPORT =====
document.getElementById('btnCsvExport').onclick=()=>{
  const data=getFilteredImoveis();
  if(data.length===0){toast('Nenhum imóvel para exportar.','error');return;}
  const header='inscricao;matricula;logradouro;numero;bairro;cidade;tipo;area_terreno;area_construida;status;coletado_em';
  const rows=data.map(i=>`${i.inscricao};${i.matricula};${i.logradouro};${i.numero};${i.bairro};${i.cidade};${i.tipo};${i.area_terreno};${i.area_construida};${i.status};${i.coletado_em}`);
  const csv='\uFEFF'+header+'\n'+rows.join('\n');
  const blob=new Blob([csv],{type:'text/csv;charset=utf-8;'});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='imoveis_camboriu.csv';a.click();
  toast('CSV exportado com sucesso!');
};

// ===== FICHA =====
function openFicha(id){
  const im=imoveis.find(i=>i.id===id);if(!im)return;
  const ctm=`https://camboriu.ctmgeo.com.br/mapa/modulos/cadastro-imobiliario/`;
  document.getElementById('fichaBody').innerHTML=`
    <div class="ficha-grid">
      <div class="ficha-field"><span class="ficha-label">Inscrição Imobiliária</span><span class="ficha-value">${im.inscricao}</span></div>
      <div class="ficha-field"><span class="ficha-label">Matrícula</span><span class="ficha-value">${im.matricula}</span></div>
      <div class="ficha-field full"><span class="ficha-label">Endereço Completo</span><span class="ficha-value">${im.logradouro}, ${im.numero} – ${im.bairro}, ${im.cidade}</span></div>
      <div class="ficha-field"><span class="ficha-label">Bairro</span><span class="ficha-value">${im.bairro}</span></div>
      <div class="ficha-field"><span class="ficha-label">Cidade</span><span class="ficha-value">${im.cidade}</span></div>
      <div class="ficha-field"><span class="ficha-label">Tipo do Imóvel</span><span class="ficha-value">${im.tipo}</span></div>
      <div class="ficha-field"><span class="ficha-label">Status</span><span class="ficha-value"><span class="badge ${badgeClass(im.status)}">${im.status}</span></span></div>
      <div class="ficha-field"><span class="ficha-label">Área do Terreno</span><span class="ficha-value">${im.area_terreno} m²</span></div>
      <div class="ficha-field"><span class="ficha-label">Área Construída</span><span class="ficha-value">${im.area_construida} m²</span></div>
      <div class="ficha-field"><span class="ficha-label">Data da Coleta</span><span class="ficha-value">${im.coletado_em}</span></div>
      <div class="ficha-field"><span class="ficha-label">CTMGeo</span><span class="ficha-value"><a href="${ctm}" target="_blank" style="color:var(--gold)">${ctm}</a></span></div>
    </div>
    <div class="ficha-actions">
      <button class="btn btn-gold" onclick="addToCRM(${im.id})">Adicionar ao CRM</button>
      <button class="btn btn-outline" onclick="exportPDF(${im.id})">Exportar PDF</button>
      <button class="btn btn-outline" onclick="toast('Marcado como oportunidade!','info')">Marcar Oportunidade</button>
    </div>`;
  document.getElementById('fichaModal').classList.add('open');
}

document.getElementById('fichaClose').onclick=()=>document.getElementById('fichaModal').classList.remove('open');
document.getElementById('fichaModal').onclick=e=>{if(e.target===document.getElementById('fichaModal'))document.getElementById('fichaModal').classList.remove('open');};

function addToCRM(id){
  const im=imoveis.find(i=>i.id===id);
  document.getElementById('fichaModal').classList.remove('open');
  navigate('crm');
  document.getElementById('crmImovel').value=im.inscricao;
  document.getElementById('crmModal').classList.add('open');
}

function exportPDF(id){
  const im=imoveis.find(i=>i.id===id);
  const w=window.open('','_blank');
  w.document.write(`<html><head><title>Ficha – ${im.inscricao}</title><style>body{font-family:Arial;padding:2rem;color:#222}h1{color:#B8952E;border-bottom:2px solid #D6B15F;padding-bottom:0.5rem}table{width:100%;border-collapse:collapse;margin-top:1rem}td{padding:0.5rem;border-bottom:1px solid #eee}td:first-child{font-weight:bold;width:200px;color:#555}</style></head><body>
  <h1>Ficha do Imóvel</h1><table>
  <tr><td>Inscrição</td><td>${im.inscricao}</td></tr>
  <tr><td>Matrícula</td><td>${im.matricula}</td></tr>
  <tr><td>Endereço</td><td>${im.logradouro}, ${im.numero}</td></tr>
  <tr><td>Bairro</td><td>${im.bairro}</td></tr>
  <tr><td>Cidade</td><td>${im.cidade}</td></tr>
  <tr><td>Tipo</td><td>${im.tipo}</td></tr>
  <tr><td>Área Terreno</td><td>${im.area_terreno} m²</td></tr>
  <tr><td>Área Construída</td><td>${im.area_construida} m²</td></tr>
  <tr><td>Status</td><td>${im.status}</td></tr>
  <tr><td>Coletado em</td><td>${im.coletado_em}</td></tr>
  </table><p style="margin-top:2rem;color:#999;font-size:0.8rem">NOX Imobiliária – Gerado em ${new Date().toLocaleString('pt-BR')}</p></body></html>`);
  w.document.close();w.print();
  toast('PDF aberto para impressão');
}

// ===== CRM =====
function crmBadge(s){
  const m={'Novo':'badge-novo','Contatado':'badge-contatado','Interessado':'badge-interessado','Sem interesse':'badge-sem-interesse'};
  return m[s]||'badge-novo';
}

function renderCRM(){
  const search=document.getElementById('filterCrmSearch').value.toLowerCase();
  const filtered=contatos.filter(c=>{
    if(search&&!c.nome.toLowerCase().includes(search)&&!c.cpf.includes(search))return false;
    return true;
  });
  if(filtered.length===0){
    document.getElementById('crmBody').innerHTML=`<tr><td colspan="10" style="text-align:center;padding:3rem;color:var(--gray-500)">Nenhum contato cadastrado.</td></tr>`;
    document.getElementById('crmCount').textContent='0 contatos';
    return;
  }
  document.getElementById('crmBody').innerHTML=filtered.map(c=>`<tr>
    <td><span class="clickable" onclick="openFichaByInscricao('${c.imovel}')">${c.imovel||'–'}</span></td>
    <td>${c.nome||'–'}</td>
    <td>${c.cpf||'–'}</td>
    <td>${c.logradouro||'–'}</td>
    <td>${c.numero||'–'}</td>
    <td>${c.bairro||'–'}</td>
    <td>${c.cidade||'–'}</td>
    <td>${c.cep||'–'}</td>
    <td>${c.blocoApto||'–'}</td>
    <td>
      <button class="btn btn-danger" style="padding: 0.3rem 0.6rem; font-size: 0.8rem;" onclick="deleteCRMContato('${c.imovel}')">Excluir</button>
    </td>
  </tr>`).join('');
  document.getElementById('crmCount').textContent=`${filtered.length} contatos`;
}

async function deleteCRMContato(inscricao) {
  if (!confirm(`Tem certeza que deseja excluir a inscrição ${inscricao}?`)) return;
  
  const res = await apiCall('DELETE', `/api/crm/contatos/${inscricao}`);
  if (res && res.ok) {
    toast('Contato excluído com sucesso!', 'success');
    // Remove from local array
    contatos = contatos.filter(c => c.imovel !== inscricao);
    renderCRM();
  } else {
    toast('Erro ao excluir contato.', 'error');
  }
}

document.querySelectorAll('#filterCrmSearch').forEach(el=>el.addEventListener('input',renderCRM));

function openFichaByInscricao(insc){const im=imoveis.find(i=>i.inscricao===insc);if(im)openFicha(im.id);}

document.getElementById('btnAddContato').onclick=()=>{
  document.getElementById('crmForm').reset();document.getElementById('crmEditId').value='';
  document.getElementById('crmModalTitle').textContent='Novo Contato';
  document.getElementById('crmModal').classList.add('open');
};

function editContato(id){
  const c=contatos.find(x=>x.id===id);if(!c)return;
  document.getElementById('crmEditId').value=c.id;
  document.getElementById('crmImovel').value=c.imovel;
  document.getElementById('crmNome').value=c.nome;
  document.getElementById('crmCpf').value=c.cpf;
  document.getElementById('crmRua').value=c.logradouro;
  document.getElementById('crmNumero').value=c.numero;
  document.getElementById('crmModalTitle').textContent='Editar Contato';
  document.getElementById('crmModal').classList.add('open');
}

document.getElementById('crmForm').onsubmit=e=>{
  e.preventDefault();
  const editId=document.getElementById('crmEditId').value;
  const obj={
    imovel:document.getElementById('crmImovel').value,
    nome:document.getElementById('crmNome').value,
    cpf:document.getElementById('crmCpf').value,
    logradouro:document.getElementById('crmRua').value,
    numero:document.getElementById('crmNumero').value
  };
  if(editId){
    const idx=contatos.findIndex(c=>c.id===parseInt(editId));
    if(idx>-1)Object.assign(contatos[idx],obj);
  }else{
    obj.id=contatos.length?Math.max(...contatos.map(c=>c.id))+1:1;
    contatos.push(obj);
  }
  saveContatos();
  document.getElementById('crmModal').classList.remove('open');
  renderCRM();toast(editId?'Contato atualizado!':'Contato adicionado!');
};

document.getElementById('crmModalClose').onclick=()=>document.getElementById('crmModal').classList.remove('open');
document.getElementById('crmCancelBtn').onclick=()=>document.getElementById('crmModal').classList.remove('open');
document.getElementById('crmModal').onclick=e=>{if(e.target===document.getElementById('crmModal'))document.getElementById('crmModal').classList.remove('open');};


// ===== CAPTAÇÃO AUTOMÁTICA CTMGeo API =====
const API_BASE = 'http://localhost:3001';
let pollingInterval = null;
let lastLogCount = 0;

async function apiCall(method, endpoint, body) {
  try {
    const opts = { method, headers: { 'Content-Type': 'application/json' } };
    if (body) opts.body = JSON.stringify(body);
    const res = await fetch(API_BASE + endpoint, opts);
    return await res.json();
  } catch (err) { console.error('API error:', err); return null; }
}

// -- FONTES DE BUSCA --
async function loadFontes() {
  const data = await apiCall('GET', '/api/captacao/sources');
  const tbody = document.getElementById('fontesBody');
  if (!data || data.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:1rem;color:var(--gray-500)">Nenhuma fonte cadastrada.</td></tr>';
    document.getElementById('capFontes').textContent = '0';
    return;
  }
  tbody.innerHTML = data.map(f => `<tr>
    <td>${f.name}</td>
    <td><a href="${f.url}" target="_blank" style="color:var(--gold);text-decoration:none;">Link</a></td>
    <td>${f.purpose}</td>
    <td><span class="badge ${f.status==='active'?'badge-regular':'badge-irregular'}">${f.status}</span></td>
    <td>
      <button class="btn btn-sm btn-outline" style="color:var(--red);border-color:var(--red);" onclick="excluirFonte(${f.id})">×</button>
    </td>
  </tr>`).join('');
  document.getElementById('capFontes').textContent = data.length;
}

document.getElementById('formFonte').onsubmit = async (e) => {
  e.preventDefault();
  const data = {
    name: document.getElementById('fonteNome').value.trim(),
    url: document.getElementById('fonteUrl').value.trim(),
    purpose: document.getElementById('fonteFinalidade').value,
    status: 'active'
  };
  const res = await apiCall('POST', '/api/captacao/sources', data);
  if (res && res.ok) {
    toast('Fonte adicionada!', 'success');
    document.getElementById('formFonte').reset();
    loadFontes();
  } else {
    toast('Erro ao adicionar fonte', 'error');
  }
};

window.excluirFonte = async function(id) {
  if(!confirm('Remover fonte?')) return;
  const res = await apiCall('DELETE', '/api/captacao/sources/' + id);
  if(res && res.ok) { toast('Removida','success'); loadFontes(); }
};

// -- IMÓVEIS CAPTADOS --
async function loadCaptacoes() {
  const data = await apiCall('GET', '/api/captacao/properties');
  const tbody = document.getElementById('captacaoBody');
  if (!data || data.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:2rem;color:var(--gray-500)">Nenhum imóvel captado ainda. Inicie o motor.</td></tr>';
    return;
  }
  const badge = s => s==='validated'?'badge-regular':s==='review_needed'?'badge-analise':s==='error'?'badge-irregular':'badge-pendente';
  tbody.innerHTML = data.map(im => `<tr>
    <td><div style="font-weight:600;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${im.title}">${im.title}</div><div style="font-size:.75rem;color:var(--gray-400);">${im.source_name}</div></td>
    <td>${im.purpose}</td>
    <td>${im.property_type || '-'}</td>
    <td><div style="max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${im.street || '-'}, ${im.number || '-'}</div><div style="font-size:.75rem;color:var(--gray-400);">${im.neighborhood || '-'}</div></td>
    <td><span class="badge ${badge(im.status)}">${im.status}</span></td>
    <td>${im.confidence || '-'}</td>
    <td style="color:var(--gold);font-weight:600;">${im.ctmgeo_general_registration || '-'}</td>
    <td>
      <button class="btn btn-outline btn-sm" onclick="alert('Funcionalidade Ver em desenvolvimento')">Ver</button>
    </td>
  </tr>`).join('');
}

document.getElementById('btnCapRefresh').onclick = loadCaptacoes;

// -- ENGINE POLLING --
function updateCapUI(data) {
  if (!data) return;
  const el = document.getElementById('capStatus');
  el.textContent = data.status + (data.currentPhase ? ` (${data.currentPhase})` : '');
  const colors = {'Rodando':'var(--green)','Pausado':'var(--orange)','Finalizado':'var(--gold)','Erro':'var(--red)','Parado':'var(--gray-500)','Cancelado':'var(--red)'};
  el.style.color = colors[data.status] || 'var(--gold)';
  
  if (data.stats) {
    document.getElementById('capEncontrados').textContent = data.stats.found || 0;
    document.getElementById('capValidados').textContent = data.stats.validated || 0;
    document.getElementById('capColetados').textContent = data.stats.collected || 0;
    document.getElementById('capRevisar').textContent = data.stats.review_needed || 0;
    document.getElementById('capErros').textContent = (data.stats.error || 0) + (data.stats.duplicated || 0);
  }
  
  const running = data.status === 'Rodando';
  const paused = data.status === 'Pausado';
  document.getElementById('btnCapStart').disabled = running || paused;
  document.getElementById('btnCapPause').disabled = !running;
  document.getElementById('btnCapResume').disabled = !paused;
  document.getElementById('btnCapCancel').disabled = !(running || paused);
}

async function pollCapStatus() {
  const status = await apiCall('GET', '/api/captacao/status');
  updateCapUI(status);
  const logs = await apiCall('GET', '/api/captacao/logs?since=' + lastLogCount);
  if (logs && logs.length > 0) {
    const logEl = document.getElementById('capLog');
    logs.forEach(entry => {
      let color = '#ccc';
      if(entry.type==='success') color='var(--green)';
      if(entry.type==='error') color='var(--red)';
      if(entry.type==='warning') color='var(--orange)';
      if(entry.type==='info') color='var(--gold)';
      logEl.innerHTML += `<div class="log-entry" style="color:${color};"><span class="time">[${entry.time}][${entry.step}]</span> ${entry.msg}</div>`;
    });
    logEl.scrollTop = logEl.scrollHeight;
    lastLogCount += logs.length;
    
    // Auto-refresh tables periodically if there are logs
    if (Math.random() > 0.7) loadCaptacoes();
  }
  if (status && (status.status === 'Finalizado' || status.status === 'Parado' || status.status === 'Erro' || status.status === 'Cancelado')) {
    if (pollingInterval) { clearInterval(pollingInterval); pollingInterval = null; }
    loadCaptacoes();
  }
}

function startCapPolling() {
  if (pollingInterval) clearInterval(pollingInterval);
  pollingInterval = setInterval(pollCapStatus, 2000);
  pollCapStatus();
}

// -- ENGINE BUTTONS --
document.getElementById('btnCapStart').onclick = async () => {
  lastLogCount = 0;
  document.getElementById('capLog').innerHTML = '';
  const config = {
    finalidade: document.getElementById('capFiltroFinalidade').value,
    tipo: document.getElementById('capFiltroTipo').value,
    bairro: document.getElementById('capFiltroBairro').value,
    limite: document.getElementById('capFiltroLimite').value
  };
  const res = await apiCall('POST', '/api/captacao/start', config);
  if (res && res.ok) {
    toast('Motor de Captação Iniciado!', 'success');
    startCapPolling();
  } else toast('Erro ao iniciar motor', 'error');
};

document.getElementById('btnCapPause').onclick = async () => {
  await apiCall('POST', '/api/captacao/pause'); toast('Pausado', 'info'); pollCapStatus();
};
document.getElementById('btnCapResume').onclick = async () => {
  await apiCall('POST', '/api/captacao/resume'); toast('Retomado', 'info'); pollCapStatus();
};
document.getElementById('btnCapCancel').onclick = async () => {
  if (!confirm('Cancelar captação em andamento?')) return;
  await apiCall('POST', '/api/captacao/cancel'); toast('Cancelado', 'warning'); pollCapStatus();
};
document.getElementById('btnCapClearLogs').onclick = () => {
  lastLogCount = 0;
  document.getElementById('capLog').innerHTML = '<div class="log-entry" style="color:var(--green);"><span class="time">[Sistema]</span> Logs limpos.</div>';
  toast('Logs locais limpos', 'info');
};

// Initial load
setTimeout(() => {
  loadFontes();
  loadCaptacoes();
  pollCapStatus();
}, 500);



// ===== IPTU / CND =====
let iptuLogCount = 0;
let iptuPollingInterval = null;
let iptuMode = 'iptu';

document.getElementById('btnModoIPTU').onclick = () => {
  iptuMode = 'iptu';
  document.getElementById('btnModoIPTU').classList.add('active', 'btn-gold');
  document.getElementById('btnModoIPTU').classList.remove('btn-outline');
  document.getElementById('btnModoCND').classList.remove('active', 'btn-gold');
  document.getElementById('btnModoCND').classList.add('btn-outline');
};
document.getElementById('btnModoCND').onclick = () => {
  iptuMode = 'cnd';
  document.getElementById('btnModoCND').classList.add('active', 'btn-gold');
  document.getElementById('btnModoCND').classList.remove('btn-outline');
  document.getElementById('btnModoIPTU').classList.remove('active', 'btn-gold');
  document.getElementById('btnModoIPTU').classList.add('btn-outline');
};

function resetStepTracker() {
  document.querySelectorAll('.iptu-step').forEach(el => {
    el.classList.remove('active', 'done', 'error', 'captcha');
  });
}

function updateIptuUI(data) {
  if (!data) return;
  const el = document.getElementById('iptuStatus');
  el.textContent = data.status;
  const colors = {'Rodando':'var(--green)','Finalizado':'var(--gold)','Erro':'var(--red)','Parado':'var(--gray-500)', 'Aguardando Captcha':'var(--orange)'};
  el.style.color = colors[data.status] || 'var(--gold)';
  
  if (data.currentEtapa) document.getElementById('iptuEtapa').textContent = data.currentEtapa;

  resetStepTracker();
  let stepFound = false;
  document.querySelectorAll('.iptu-step').forEach(el => {
    const stepName = el.querySelector('.step-text').textContent;
    if (data.currentEtapa && stepName.toLowerCase().includes(data.currentEtapa.toLowerCase().split(' ')[0])) {
       el.classList.add('active');
       if (data.status === 'Aguardando Captcha') el.classList.add('captcha');
       if (data.status === 'Erro') el.classList.add('error');
       stepFound = true;
    } else if (!stepFound && data.status !== 'Parado') {
       el.classList.add('done');
    }
  });

  if (data.status === 'Aguardando Captcha') {
    document.getElementById('captchaAlert').style.display = 'flex';
  } else {
    document.getElementById('captchaAlert').style.display = 'none';
  }

  document.getElementById('btnIptuConsultar').disabled = (data.status === 'Rodando' || data.status === 'Aguardando Captcha');
  document.getElementById('btnIptuRetry').disabled = (data.status === 'Rodando' || data.status === 'Aguardando Captcha');
}

async function pollIptuStatus() {
  const status = await apiCall('GET', '/api/iptu/status');
  updateIptuUI(status);
  const logs = await apiCall('GET', '/api/iptu/logs?since=' + iptuLogCount);
  if (logs && logs.length > 0) {
    const logEl = document.getElementById('iptuLog');
    logs.forEach(entry => {
      let color = '#ccc';
      if(entry.type==='success') color='var(--green)';
      if(entry.type==='error') color='var(--red)';
      if(entry.type==='warning') color='var(--orange)';
      if(entry.type==='info') color='var(--gold)';
      logEl.innerHTML += `<div class="log-entry" style="color:${color};"><span class="time">[${entry.time}]</span> ${entry.msg}</div>`;
    });
    logEl.scrollTop = logEl.scrollHeight;
    iptuLogCount += logs.length;
  }
  if (status && (status.status === 'Finalizado' || status.status === 'Parado' || status.status === 'Erro')) {
    if (iptuPollingInterval) { clearInterval(iptuPollingInterval); iptuPollingInterval = null; }
    if (status.status === 'Finalizado' && status.lastResult) {
       document.getElementById('iptuResultPanel').style.display = 'block';
       document.getElementById('iptuResName').textContent = status.lastResult.nome || '-';
       document.getElementById('iptuResDoc').textContent = status.lastResult.cpf || status.lastResult.documento_parcial || '-';
       document.getElementById('iptuResEnd').textContent = status.lastResult.endereco || status.lastResult.logradouro || '-';
       document.getElementById('btnIptuSendCRM').style.display = 'inline-flex';
    }
  }
}

function startIptuPolling() {
  if (iptuPollingInterval) clearInterval(iptuPollingInterval);
  iptuPollingInterval = setInterval(pollIptuStatus, 1500);
  pollIptuStatus();
}

document.getElementById('btnIptuConsultar').onclick = async () => {
  const inscricao = document.getElementById('iptuInscricao').value.trim();
  if (!inscricao) { toast('Insira uma inscrição', 'error'); return; }
  
  iptuLogCount = 0;
  document.getElementById('iptuLog').innerHTML = '';
  document.getElementById('iptuResultPanel').style.display = 'none';
  document.getElementById('btnIptuViewCRM').style.display = 'none';
  resetStepTracker();
  
  const res = await apiCall('POST', '/api/iptu/consultar', { inscricao, modo: iptuMode });
  if (res && res.ok) {
     toast('Consulta iniciada!', 'success');
     startIptuPolling();
  } else {
     toast('Erro ao iniciar', 'error');
  }
};

document.getElementById('btnCaptchaResolvido').onclick = async () => {
  const res = await apiCall('POST', '/api/iptu/captcha-resolved');
  if (res && res.ok) {
     document.getElementById('captchaAlert').style.display = 'none';
     toast('Aguardando continuação...', 'info');
  }
};

document.getElementById('btnIptuLimpar').onclick = async () => {
  await apiCall('POST', '/api/iptu/clear');
  iptuLogCount = 0;
  document.getElementById('iptuLog').innerHTML = '<div class="log-entry"><span class="time">[Sistema]</span> Console limpo.</div>';
  document.getElementById('iptuResultPanel').style.display = 'none';
  document.getElementById('iptuStatus').textContent = 'Parado';
  document.getElementById('iptuStatus').style.color = 'var(--gold)';
  document.getElementById('iptuEtapa').textContent = '–';
  document.getElementById('captchaAlert').style.display = 'none';
  document.getElementById('btnIptuRetry').disabled = true;
  document.getElementById('btnIptuViewCRM').style.display = 'none';
  resetStepTracker();
  toast('Console limpo', 'info');
};

document.getElementById('btnIptuRetry').onclick = async () => {
  const inscricao = document.getElementById('iptuInscricao').value.trim();
  iptuLogCount = 0;
  document.getElementById('iptuLog').innerHTML = '';
  document.getElementById('iptuResultPanel').style.display = 'none';
  resetStepTracker();
  
  const res = await apiCall('POST', '/api/iptu/retry', { inscricao, modo: iptuMode });
  if (res && res.ok) {
     toast('Retentativa iniciada!', 'success');
     startIptuPolling();
  }
};

document.getElementById('btnIptuSendCRM').onclick = async () => {
  const status = await apiCall('GET', '/api/iptu/status');
  if (!status || !status.lastResult) return;
  const res = await apiCall('POST', '/api/crm/contatos', status.lastResult);
  if (res && res.ok) {
     toast('Salvo no CRM!', 'success');
     document.getElementById('btnIptuViewCRM').style.display = 'inline-flex';
  }
};

// ===== LOAD CRM FROM BACKEND =====
async function loadCrmFromBackend() {
  try {
    const data = await apiCall('GET', '/api/crm/contatos');
    if (data && Array.isArray(data) && data.length > 0) {
      // Merge backend contatos with localStorage contatos
      const backendContatos = data.map(c => {
        // Parse observacoes for extra fields
        const obs = c.observacoes || '';
        const parseObs = (label) => {
          const m = obs.match(new RegExp(label + ':\\s*([^|]+)', 'i'));
          return m ? m[1].trim() : '';
        };
        
        return {
          id: c.id + 10000,
          imovel: c.inscricao_imobiliaria || '',
          nome: c.nome || '',
          cpf: c.cpf || '',
          logradouro: c.logradouro || c.endereco || '',
          numero: c.numero || '',
          bairro: c.bairro || parseObs('Bairro') || '',
          cidade: parseObs('Cidade') || '',
          cep: parseObs('CEP') || '',
          blocoApto: parseObs('Bloco/Apto') || '',
          _fromBackend: true,
          _backendId: c.id
        };
      });

      // Add backend contatos that don't exist in localStorage
      for (const bc of backendContatos) {
        const exists = contatos.find(c => c.imovel === bc.imovel && c._fromBackend);
        if (!exists) {
          contatos.push(bc);
        } else {
          // Update existing
          Object.assign(exists, bc);
        }
      }
      renderCRM();
    }
  } catch (err) {
    // Backend offline, use localStorage
  }
}

// Override navigate to load CRM from backend
const _origNavigate = navigate;
navigate = function(page) {
  _origNavigate(page);
  if (page === 'crm') loadCrmFromBackend();
};

