const { chromium } = require('playwright');
const dbCaptacao = require('./db_captacao');
const database = require('./database');

let browser = null;
let context = null;
let state = {
  status: 'Parado', // Rodando, Pausado, Finalizado, Erro
  currentPhase: '',
  logs: [],
  pauseFlag: false,
  stopFlag: false
};

function logMsg(msg, type = 'info', step = 'Sistema') {
  const time = new Date().toLocaleTimeString('pt-BR');
  state.logs.push({ time, msg, type, step });
  if (state.logs.length > 500) state.logs = state.logs.slice(-300);
  console.log(`[${time}][${step}] ${msg}`);
  dbCaptacao.addCaptureLog({ step, message: msg, status: type });
}

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function initBrowser() {
  if (!browser) {
    browser = await chromium.launch({ headless: false, args: ['--no-sandbox'] });
    context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  }
}

async function closeBrowser() {
  try { if (browser) await browser.close(); } catch(e){}
  browser = null; context = null;
}

// ==========================================
// PHASE 1: DISCOVERY
// ==========================================
async function runDiscoveryPhase(config) {
  state.currentPhase = 'Busca';
  const sources = dbCaptacao.getCaptureSources().filter(s => s.status === 'active');
  if (sources.length === 0) {
    logMsg('Nenhuma fonte de busca ativa encontrada. Cadastre uma fonte em "Fontes de Busca".', 'warning', 'Fontes');
    return false;
  }
  
  logMsg(`Carregando ${sources.length} fontes ativas...`, 'info', 'Fontes');
  
  await initBrowser();
  
  for (const source of sources) {
    if (state.stopFlag) break;
    while(state.pauseFlag && !state.stopFlag) await sleep(1000);
    
    logMsg(`Fonte: ${source.name} - buscando imóveis...`, 'info', 'Busca');
    const page = await context.newPage();
    try {
      await page.goto(source.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      // Very basic extraction heuristic - finding property links
      // This is a naive implementation and should be adapted per portal
      const links = await page.$$eval('a', anchors => anchors.map(a => ({ text: a.innerText, href: a.href })));
      
      let foundCount = 0;
      for (const link of links) {
        if (!link.href || !link.text) continue;
        const txt = link.text.toLowerCase();
        // Check if it looks like a property listing in Camboriu
        if ((txt.includes('venda') || txt.includes('aluguel') || txt.includes('quarto')) && txt.includes('cambori')) {
          foundCount++;
          
          // Try to extract basic data
          const priceMatch = txt.match(/R\$\s*[\d\.,]+/);
          const price = priceMatch ? priceMatch[0] : '';
          
          // Save to DB
          const result = dbCaptacao.saveCapturedProperty({
            title: link.text.substring(0, 100),
            purpose: txt.includes('aluguel') ? 'Aluguel' : 'Venda',
            city: 'Camboriú',
            state: 'SC',
            price: price,
            source_url: link.href,
            source_name: source.name,
            status: 'found',
            confidence: 'low'
          });
          
          if (result.duplicated) {
             // logMsg(`Ignorado duplicado: ${link.href}`, 'warning', 'Busca');
          }
        }
      }
      logMsg(`${foundCount} imóveis potenciais encontrados na fonte ${source.name}`, 'success', 'Busca');
    } catch(e) {
      logMsg(`Erro ao buscar na fonte ${source.name}: ${e.message}`, 'error', 'Busca');
    } finally {
      await page.close();
    }
  }
  return true;
}

// ==========================================
// PHASE 2: VALIDATION
// ==========================================
async function runValidationPhase() {
  state.currentPhase = 'Validação';
  const properties = dbCaptacao.getCapturedProperties().filter(p => p.status === 'found');
  logMsg(`Verificando disponibilidade de ${properties.length} imóveis encontrados...`, 'info', 'Validação');
  
  if (properties.length === 0) return;
  await initBrowser();
  
  for (const prop of properties) {
    if (state.stopFlag) break;
    while(state.pauseFlag && !state.stopFlag) await sleep(1000);
    
    if (!prop.source_url || !prop.source_url.startsWith('http')) continue;
    
    const page = await context.newPage();
    try {
      await page.goto(prop.source_url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      const text = await page.evaluate(() => document.body.innerText.toLowerCase());
      
      const isUnavailable = text.includes('indisponível') || text.includes('já alugado') || text.includes('vendido') || text.includes('página não encontrada') || text.includes('ops!');
      
      if (isUnavailable) {
        dbCaptacao.updateCapturedPropertyCTMGeo(prop.id, { status: 'ignored', notes: 'Imóvel parece indisponível na origem.' });
      } else {
        // Try to extract address if missing
        let confidence = prop.confidence;
        let neighborhood = prop.neighborhood;
        let street = prop.street;
        let number = prop.number;
        
        // Simple heuristic extraction from text
        if (!neighborhood && text.includes('bairro')) {
          const bMatch = text.match(/bairro[\s:]+([a-záéíóúâêôãõç\s]+)/i);
          if (bMatch) neighborhood = bMatch[1].trim().substring(0, 30);
        }
        if (!street && text.includes('rua')) {
           const sMatch = text.match(/rua[\s:]+([a-záéíóúâêôãõç\s]+)/i);
           if (sMatch) street = 'Rua ' + sMatch[1].trim().substring(0, 40);
        }
        
        if (neighborhood && street) confidence = 'medium';
        if (neighborhood && street && text.match(/\d{2,4}/)) confidence = 'high'; // has number
        
        // Update DB
        dbCaptacao.saveCapturedProperty({
          ...prop,
          neighborhood: neighborhood || prop.neighborhood,
          street: street || prop.street,
          confidence: confidence,
          status: 'validated'
        });
      }
    } catch(e) {
      dbCaptacao.updateCapturedPropertyCTMGeo(prop.id, { status: 'review_needed', notes: 'Falha ao acessar URL para validação: ' + e.message });
    } finally {
      await page.close();
    }
  }
  logMsg(`Validação concluída.`, 'success', 'Validação');
}

// ==========================================
// PHASE 3: CTMGEO ENRICHMENT
// ==========================================
// (Using the logic we previously built in scraper.js, adapted for new table)

async function startCaptacao(config) {
  if (state.status === 'Rodando') return;
  state.status = 'Rodando';
  state.stopFlag = false;
  state.pauseFlag = false;
  state.logs = [];
  dbCaptacao.clearCaptureLogs();
  
  logMsg('Iniciando captação automática', 'info', 'Sistema');
  
  try {
    // Phase 1
    const hasSources = await runDiscoveryPhase(config);
    if (!hasSources) {
       logMsg('Automação de busca cancelada por falta de fontes.', 'error', 'Sistema');
    } else {
       // Phase 2
       await runValidationPhase();
       
       // Phase 3 (CTMGeo)
       // TO-DO: Call the CTMGeo extraction for 'validated' properties.
       // We can reuse processarImovel logic from scraper.js
       logMsg('Iniciando integração CTMGeo para imóveis validados...', 'info', 'CTMGeo');
       // Dummy for now until we link it
       logMsg('Integração com novo fluxo CTMGeo será implementada em seguida.', 'info', 'CTMGeo');
    }
    
    if (!state.stopFlag) {
      logMsg('Captação automática finalizada com sucesso.', 'success', 'Sistema');
      state.status = 'Finalizado';
    }
  } catch (err) {
    logMsg(`Erro fatal: ${err.message}`, 'error', 'Sistema');
    state.status = 'Erro';
  } finally {
    await closeBrowser();
  }
}

function pauseCaptacao() {
  if (state.status === 'Rodando') {
    state.pauseFlag = true;
    state.status = 'Pausado';
    logMsg('Processo pausado pelo usuário.', 'warning', 'Sistema');
  }
}

function resumeCaptacao() {
  if (state.status === 'Pausado') {
    state.pauseFlag = false;
    state.status = 'Rodando';
    logMsg('Processo retomado.', 'info', 'Sistema');
  }
}

function cancelCaptacao() {
  if (state.status === 'Rodando' || state.status === 'Pausado') {
    state.stopFlag = true;
    state.pauseFlag = false;
    state.status = 'Cancelado';
    logMsg('Processo cancelado pelo usuário.', 'error', 'Sistema');
  }
}

function getStatus() {
  return {
    status: state.status,
    currentPhase: state.currentPhase,
    stats: dbCaptacao.getCapturedStats()
  };
}

module.exports = {
  startCaptacao, pauseCaptacao, resumeCaptacao, cancelCaptacao, getStatus,
  getLogs: (since=0) => state.logs.slice(since)
};
