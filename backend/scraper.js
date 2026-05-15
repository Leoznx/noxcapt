const { chromium } = require('playwright');
const database = require('./database');

const CTMGEO_URL = 'https://camboriu.ctmgeo.com.br/mapa/modulos/cadastro-imobiliario/';

// ===== Scraper State =====
let state = {
  status: 'Parado',
  found: 0, saved: 0, errors: 0, revisar: 0,
  totalImoveis: 0, currentIndex: 0,
  startTime: null, logs: [],
  currentImovelNome: '', filtroUsado: 'todos'
};

let browser = null;
let page = null;
let pauseFlag = false;
let stopFlag = false;

function addLog(msg, type = '') {
  const time = new Date().toLocaleTimeString('pt-BR');
  state.logs.push({ time, msg, type });
  if (state.logs.length > 500) state.logs = state.logs.slice(-300);
  console.log(`[${time}] ${msg}`);
}

function getStatus() {
  const elapsed = state.startTime ? Math.round((Date.now() - state.startTime) / 1000) : 0;
  const remaining = Math.max(0, state.totalImoveis - state.currentIndex);
  const estimatedSecs = remaining * 15;
  return {
    status: state.status,
    found: state.found, saved: state.saved,
    errors: state.errors, revisar: state.revisar,
    totalImoveis: state.totalImoveis,
    currentIndex: state.currentIndex,
    elapsed,
    estimatedTime: estimatedSecs > 60 ? Math.ceil(estimatedSecs / 60) + 'min' : estimatedSecs + 's',
    progress: state.totalImoveis > 0 ? Math.round(state.currentIndex / state.totalImoveis * 100) : 0,
    totalDb: database.getCarteiraCount(),
    currentImovelNome: state.currentImovelNome,
    filtroUsado: state.filtroUsado,
    stats: database.getCarteiraStats()
  };
}

function getLogs(since = 0) { return state.logs.slice(since); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ===== Generate address search variations =====
function gerarVariacoesBusca(imovel) {
  const rua = (imovel.logradouro || '').trim();
  const num = (imovel.numero || '').trim();
  const bairro = (imovel.bairro || '').trim();
  const cidade = (imovel.cidade || 'Camboriú').trim();
  const estado = (imovel.estado || 'SC').trim();

  const variacoes = [];

  // 1. Endereço completo: "Rua Santo Antonio, 131, São Francisco De Assis - Camboriú/SC"
  if (rua && num && bairro) {
    variacoes.push(`${rua}, ${num}, ${bairro} - ${cidade}/${estado}`);
  }
  // 2. Rua + número: "Rua Santo Antonio, 131"
  if (rua && num) {
    variacoes.push(`${rua}, ${num}`);
  }
  // 3. Rua e número sem vírgula: "Santo Antonio 131"
  if (rua && num) {
    const ruaSemPrefixo = rua.replace(/^(Rua|Av\.?|Avenida|Trav\.?|Travessa|Rod\.?|Rodovia|Estrada|Servidão)\s+/i, '');
    variacoes.push(`${ruaSemPrefixo} ${num}`);
  }
  // 4. Rua + bairro: "Rua Santo Antonio São Francisco De Assis"
  if (rua && bairro) {
    variacoes.push(`${rua} ${bairro}`);
  }
  // 5. Rua + cidade + estado: "Rua Santo Antonio Camboriú SC"
  if (rua) {
    variacoes.push(`${rua} ${cidade} ${estado}`);
  }
  // 6. Só a rua
  if (rua) {
    variacoes.push(rua);
  }

  return variacoes;
}

// ===== Check if property type is multi-unit (apartment, building, etc.) =====
function isMultiUnit(tipoImovel) {
  const multi = ['apartamento', 'prédio', 'predio', 'sala', 'sala comercial', 'sobrado geminado', 'kitinete', 'loja'];
  return multi.includes((tipoImovel || '').toLowerCase());
}

// ===== Extract inscription data from the CTMGeo sidebar/popup =====
async function extractInscriptionData(pg) {
  try {
    return await pg.evaluate(() => {
      const result = { inscricoes: [], textoCompleto: '' };

      // Gather all text from panels/sidebars
      const panels = document.querySelectorAll(
        '.sidebar-left, .panel-left, [class*="sidebar"], [class*="panel"], ' +
        '.ol-popup, .popup-content, [class*="popup"], [class*="identificar"], ' +
        '[class*="cadastro"], [class*="content"], [class*="resultado"], [class*="detalhe"]'
      );

      let fullText = '';
      panels.forEach(p => {
        const t = p.innerText.trim();
        if (t.length > 10 && t.length < 10000) fullText += '\n' + t;
      });

      result.textoCompleto = fullText;

      // Extract all inscriptions found
      const inscRegex = /inscri[çc][aã]o[:\s]*([0-9.\-\/]+)/gi;
      let m;
      while ((m = inscRegex.exec(fullText)) !== null) {
        if (!result.inscricoes.includes(m[1].trim())) {
          result.inscricoes.push(m[1].trim());
        }
      }

      // Also try common inscription format patterns
      const fmtRegex = /(\d{2}\.\d{2}\.\d{3}\.\d{3,4}(?:\.\d{3})?)/g;
      while ((m = fmtRegex.exec(fullText)) !== null) {
        if (!result.inscricoes.includes(m[1].trim())) {
          result.inscricoes.push(m[1].trim());
        }
      }

      // Extract structured fields
      const extract = (patterns) => {
        for (const pat of patterns) {
          const match = fullText.match(pat);
          if (match && match[1]) return match[1].trim();
        }
        return '';
      };

      result.logradouro = extract([/logradouro[:\s]*([^\n\r]+)/i, /endere[çc]o[:\s]*([^\n\r]+)/i]);
      result.bairro = extract([/bairro[:\s]*([^\n\r]+)/i]);
      result.numero = extract([/n[úu]mero[:\s]*([^\n\r]+)/i]);
      result.quadra = extract([/quadra[:\s]*([^\n\r]+)/i]);
      result.lote = extract([/lote[:\s]*([^\n\r]+)/i]);
      result.bloco = extract([/bloco[:\s]*([A-Za-z0-9]+)/i, /torre[:\s]*([A-Za-z0-9]+)/i]);
      result.unidade = extract([/(?:apto|apt|apartamento|unidade|un|sala|sl)\.?[:\s]*(\d{2,4})/i]);
      result.areaTerreno = extract([/[áa]rea\s*(?:do\s*)?terr[ei]no[:\s]*([\d.,]+)/i]);
      result.areaConstruida = extract([/[áa]rea\s*constru[íi]da[:\s]*([\d.,]+)/i]);

      return result;
    });
  } catch { return null; }
}

// ===== Search for a property in CTMGeo using the search field =====
async function searchInCTMGeo(pg, query) {
  addLog(`[CTMGeo] Pesquisando: "${query}"`, 'info');

  try {
    // Find the search input
    const inputs = await pg.$$('input[type="text"], input[type="search"]');
    let searchInput = null;
    for (const inp of inputs) {
      const ph = (await inp.getAttribute('placeholder') || '').toLowerCase();
      const title = (await inp.getAttribute('title') || '').toLowerCase();
      if (ph.includes('endereço') || ph.includes('busca') || ph.includes('pesquis') ||
          ph.includes('logradouro') || title.includes('pesquis') || title.includes('endereço')) {
        searchInput = inp; break;
      }
    }
    // Fallback: try search icon first
    if (!searchInput) {
      const searchIcon = await pg.$('button[title*="usca"], [class*="search"], [title*="Pesquisar"], .ol-search');
      if (searchIcon) {
        await searchIcon.click();
        await sleep(1000);
        // Try to find input again
        const inputs2 = await pg.$$('input[type="text"], input[type="search"]');
        for (const inp of inputs2) {
          const vis = await inp.isVisible().catch(() => false);
          if (vis) { searchInput = inp; break; }
        }
      }
    }
    if (!searchInput && inputs.length > 0) searchInput = inputs[0];

    if (!searchInput) {
      addLog('[CTMGeo] Campo de pesquisa não encontrado.', 'error');
      return null;
    }

    await searchInput.click();
    await searchInput.fill('');
    await sleep(300);
    await searchInput.type(query, { delay: 40 });
    await searchInput.press('Enter');
    await sleep(4000);

    // Check for results list
    const resultados = await pg.$$('.resultado, .autocomplete-result, [class*="resultado"], [class*="suggestion"], .search-result, li.result');
    if (resultados.length > 0) {
      addLog(`[CTMGeo] ${resultados.length} resultado(s) encontrado(s).`, 'success');
      // Click first result
      try {
        await resultados[0].click();
        await sleep(3000);
      } catch {}
    }

    // Extract data from whatever is showing
    const data = await extractInscriptionData(pg);
    return data;

  } catch (err) {
    addLog(`[CTMGeo] Erro na pesquisa: ${err.message}`, 'error');
    return null;
  }
}

// ===== Process a single property from the carteira =====
async function processarImovel(pg, imovel) {
  const nome = imovel.nome || `${imovel.logradouro || ''}, ${imovel.numero || ''}`.trim();
  addLog(`\n══════ Processando: ${nome} (${imovel.finalidade}) ══════`, 'info');
  state.currentImovelNome = nome;

  // If already has inscription and status is "Coletado", skip unless forced
  if (imovel.inscricao_ctmgeo && imovel.status_coleta === 'Coletado') {
    addLog(`[Pular] Já possui inscrição: ${imovel.inscricao_ctmgeo}`, 'warning');
    return;
  }

  const variacoes = gerarVariacoesBusca(imovel);
  if (variacoes.length === 0) {
    addLog('[Erro] Sem endereço para buscar.', 'error');
    database.updateCarteiraColeta({
      id: imovel.id,
      status_coleta: 'Erro',
      observacoes: 'Endereço incompleto - sem dados para pesquisar no CTMGeo'
    });
    state.errors++;
    return;
  }

  let melhorResultado = null;
  let enderecoBusca = '';

  // Try each address variation
  for (const query of variacoes) {
    if (stopFlag) return;

    const resultado = await searchInCTMGeo(pg, query);
    if (resultado && resultado.inscricoes.length > 0) {
      melhorResultado = resultado;
      enderecoBusca = query;
      addLog(`[Encontrado] ${resultado.inscricoes.length} inscrição(ões) com: "${query}"`, 'success');
      break;
    }
    addLog(`[Tentativa] Nenhum resultado com: "${query}"`, 'warning');
    await sleep(1500);
  }

  if (!melhorResultado || melhorResultado.inscricoes.length === 0) {
    addLog(`[Erro] Nenhuma inscrição encontrada para: ${nome}`, 'error');
    database.updateCarteiraColeta({
      id: imovel.id,
      status_coleta: 'Erro',
      endereco_busca: variacoes[0],
      observacoes: `Nenhuma inscrição encontrada após ${variacoes.length} tentativas`
    });
    state.errors++;
    return;
  }

  state.found++;
  const inscricoes = melhorResultado.inscricoes;

  // === Decision logic ===

  // Case 1: Single inscription found — save directly
  if (inscricoes.length === 1) {
    const inscricao = inscricoes[0];
    
    // Check if property already has a DIFFERENT inscription (conflict prevention)
    if (imovel.inscricao_ctmgeo && imovel.inscricao_ctmgeo !== inscricao) {
      addLog(`[Revisar] Inscrição diferente da existente. Antiga: ${imovel.inscricao_ctmgeo}, Nova: ${inscricao}`, 'warning');
      database.updateCarteiraColeta({
        id: imovel.id,
        status_coleta: 'Precisa Revisar',
        endereco_busca: enderecoBusca,
        opcoes_encontradas_json: JSON.stringify(inscricoes),
        observacoes: `Inscrição diferente encontrada. Anterior: ${imovel.inscricao_ctmgeo}. Nova: ${inscricao}`
      });
      state.revisar++;
      return;
    }

    addLog(`[Salvo] Inscrição: ${inscricao}`, 'success');
    database.updateCarteiraColeta({
      id: imovel.id,
      inscricao_ctmgeo: inscricao,
      inscricao_lote: inscricao,
      status_coleta: 'Coletado',
      endereco_busca: enderecoBusca,
      observacoes: `Inscrição coletada com sucesso via CTMGeo`
    });
    state.saved++;
    return;
  }

  // Case 2: Multiple inscriptions — multi-unit property
  if (isMultiUnit(imovel.tipo_imovel)) {
    addLog(`[Multi-unidade] ${inscricoes.length} inscrições encontradas para imóvel tipo ${imovel.tipo_imovel}`, 'info');
    
    const inscricaoLote = inscricoes[0]; // First inscription is usually the lot
    const inscricoesUnidades = {};
    
    for (let i = 0; i < inscricoes.length; i++) {
      const unidadeNum = melhorResultado.unidade || (i > 0 ? `Unidade ${i}` : 'Lote');
      inscricoesUnidades[unidadeNum] = inscricoes[i];
    }

    database.updateCarteiraColeta({
      id: imovel.id,
      inscricao_ctmgeo: inscricaoLote,
      inscricao_lote: inscricaoLote,
      inscricoes_unidades_json: JSON.stringify(inscricoesUnidades),
      status_coleta: 'Coletado',
      endereco_busca: enderecoBusca,
      observacoes: `${inscricoes.length} inscrições coletadas (lote + unidades)`
    });

    inscricoes.forEach((insc, i) => {
      addLog(`  → ${i === 0 ? 'Lote' : 'Unidade ' + i}: ${insc}`, 'success');
    });

    state.saved++;
    return;
  }

  // Case 3: Multiple inscriptions but NOT multi-unit — mark for review
  addLog(`[Revisar] ${inscricoes.length} inscrições possíveis — precisa revisão manual`, 'warning');
  database.updateCarteiraColeta({
    id: imovel.id,
    status_coleta: 'Precisa Revisar',
    endereco_busca: enderecoBusca,
    opcoes_encontradas_json: JSON.stringify(inscricoes),
    observacoes: `${inscricoes.length} inscrições encontradas. Escolha a correta manualmente.`
  });
  state.revisar++;
}

// ===== Main scraping function =====
async function startScraping(payload = { filtro: 'todos' }) {
  if (state.status === 'Rodando') {
    addLog('Coleta já está em andamento.', 'warning');
    return;
  }

  const filtro = payload.filtro || 'todos';
  state = {
    status: 'Rodando',
    found: 0, saved: 0, errors: 0, revisar: 0,
    totalImoveis: 0, currentIndex: 0,
    startTime: Date.now(), logs: [],
    currentImovelNome: '', filtroUsado: filtro
  };
  pauseFlag = false;
  stopFlag = false;

  // Get properties from carteira based on filter
  let imoveisList;
  if (filtro === 'venda') {
    imoveisList = database.getCarteiraByFinalidade('venda');
    addLog('Filtro: Apenas imóveis para VENDA', 'info');
  } else if (filtro === 'aluguel') {
    imoveisList = database.getCarteiraByFinalidade('aluguel');
    addLog('Filtro: Apenas imóveis para ALUGUEL', 'info');
  } else {
    imoveisList = database.getCarteiraByFinalidade('todos');
    addLog('Filtro: Venda + Aluguel (todos)', 'info');
  }

  // Filter only pendentes or errors (skip already collected)
  const pendentes = imoveisList.filter(im =>
    im.status_coleta === 'Pendente' || im.status_coleta === 'Erro'
  );

  if (pendentes.length === 0) {
    addLog('Nenhum imóvel pendente encontrado na carteira com essa finalidade.', 'warning');
    addLog('Adicione imóveis para venda/aluguel antes de iniciar a coleta.', 'info');
    state.status = 'Finalizado';
    return;
  }

  state.totalImoveis = pendentes.length;
  addLog(`${pendentes.length} imóvel(is) pendente(s) para coletar inscrição.`, 'info');
  addLog('Abrindo navegador CTMGeo...', 'info');

  try {
    browser = await chromium.launch({
      headless: false,
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });
    const context = await browser.newContext({
      viewport: { width: 1400, height: 900 },
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
    });
    page = await context.newPage();

    addLog('[CTMGeo] Acessando site...', 'info');
    await page.goto(CTMGEO_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('canvas', { timeout: 30000 });
    await sleep(5000);
    addLog('[CTMGeo] Mapa carregado.', 'success');

    // Close popups
    try {
      const closeButtons = await page.$$('button.close, .modal-close, [class*="close"], [aria-label="Close"]');
      for (const btn of closeButtons) { try { await btn.click(); await sleep(500); } catch {} }
      const okButtons = await page.$$('button:has-text("OK"), button:has-text("Entendi"), button:has-text("Fechar")');
      for (const btn of okButtons) { try { await btn.click(); await sleep(500); } catch {} }
    } catch {}

    // Process each property
    for (let i = 0; i < pendentes.length; i++) {
      while (pauseFlag && !stopFlag) await sleep(500);
      if (stopFlag) break;

      state.currentIndex = i + 1;
      const imovel = pendentes[i];

      try {
        await processarImovel(page, imovel);
      } catch (err) {
        state.errors++;
        addLog(`[Erro] Falha ao processar: ${err.message}`, 'error');
        database.updateCarteiraColeta({
          id: imovel.id,
          status_coleta: 'Erro',
          observacoes: `Erro na automação: ${err.message}`
        });
      }

      // Progress log every 3 items
      if ((i + 1) % 3 === 0 || i === pendentes.length - 1) {
        addLog(`[Progresso] ${i + 1}/${pendentes.length} | Salvos: ${state.saved} | Revisar: ${state.revisar} | Erros: ${state.errors}`, 'info');
      }

      await sleep(2000);
    }

    state.status = stopFlag ? 'Cancelado' : 'Finalizado';
    addLog(`══════ COLETA FINALIZADA ══════`, 'success');
    addLog(`Encontrados: ${state.found} | Salvos: ${state.saved} | Revisar: ${state.revisar} | Erros: ${state.errors}`, 'success');

  } catch (err) {
    state.status = 'Erro';
    addLog(`[Erro Fatal] ${err.message}`, 'error');
  } finally {
    try { if (browser) await browser.close(); } catch {}
    browser = null;
    page = null;
  }
}

function pauseScraping() {
  if (state.status === 'Rodando') {
    pauseFlag = true;
    state.status = 'Pausado';
    addLog('[Sistema] Coleta pausada.', 'warning');
  }
}

function resumeScraping() {
  if (state.status === 'Pausado') {
    pauseFlag = false;
    state.status = 'Rodando';
    addLog('[Sistema] Coleta retomada.', 'info');
  }
}

async function cancelScraping() {
  if (state.status === 'Rodando' || state.status === 'Pausado') {
    stopFlag = true;
    pauseFlag = false;
    state.status = 'Cancelado';
    addLog('[Sistema] Coleta cancelada pelo usuário.', 'warning');
    await sleep(1000);
    try { if (browser) await browser.close(); } catch {}
    browser = null;
    page = null;
  }
}

async function clearScraping() {
  stopFlag = true;
  pauseFlag = false;
  await sleep(1000);
  try { if (browser) await browser.close(); } catch {}
  browser = null;
  page = null;
  state = {
    status: 'Parado',
    found: 0, saved: 0, errors: 0, revisar: 0,
    totalImoveis: 0, currentIndex: 0,
    startTime: null, logs: [],
    currentImovelNome: '', filtroUsado: 'todos'
  };
  stopFlag = false;
  addLog('[Sistema] Fila limpa. Pronto para nova coleta.', 'info');
}

// ===== Confirm or reject a "Precisa Revisar" inscription =====
function confirmarInscricao(imovelId, inscricaoEscolhida) {
  const imovel = database.getCarteiraById(imovelId);
  if (!imovel) return { ok: false, reason: 'Imóvel não encontrado' };

  database.updateCarteiraColeta({
    id: imovelId,
    inscricao_ctmgeo: inscricaoEscolhida,
    inscricao_lote: inscricaoEscolhida,
    status_coleta: 'Coletado',
    observacoes: `Inscrição confirmada manualmente: ${inscricaoEscolhida}`
  });
  return { ok: true };
}

module.exports = {
  startScraping, pauseScraping, resumeScraping, clearScraping, cancelScraping,
  getStatus, getLogs, confirmarInscricao
};
