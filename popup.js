// DOM
const routerDomainInput = document.getElementById('router-domain');
const saveDomainBtn = document.getElementById('save-domain-btn');
const currentDomainValue = document.getElementById('current-domain-value');
const domainStatus = document.getElementById('domain-status');
const fetchIpsBtn = document.getElementById('fetch-ips-btn');
const saveBatBtn = document.getElementById('save-bat-btn');
const progress = document.getElementById('progress');
const progressText = document.getElementById('progress-text');
const resultInfo = document.getElementById('result-info');
const ipCount = document.getElementById('ip-count');
const errorMessage = document.getElementById('error-message');

let currentDomain = '';
let ipAddresses = [];
let batContent = '';

document.addEventListener('DOMContentLoaded', async () => {
  await loadSavedDomain();
  await updateCurrentDomain();
  setupEventListeners();
});

async function loadSavedDomain() {
  try {
    const result = await chrome.storage.local.get(['routerDomain']);
    if (result.routerDomain) {
      routerDomainInput.value = result.routerDomain;
    }
  } catch (error) {
    console.error('Ошибка загрузки домена:', error);
  }
}

async function updateCurrentDomain() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.url) {
      const url = new URL(tab.url);
      currentDomain = url.hostname;
      currentDomainValue.textContent = currentDomain;
      fetchIpsBtn.disabled = false;
    } else {
      currentDomainValue.textContent = 'Не определен';
      fetchIpsBtn.disabled = true;
    }
  } catch (error) {
    console.error('Ошибка получения текущего домена:', error);
    currentDomainValue.textContent = 'Ошибка';
    fetchIpsBtn.disabled = true;
  }
}

// настройка обработчиков событий
function setupEventListeners() {
  saveDomainBtn.addEventListener('click', saveRouterDomain);
  fetchIpsBtn.addEventListener('click', fetchDomainIPs);
  saveBatBtn.addEventListener('click', saveBatFile);
  
  routerDomainInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
      saveRouterDomain();
    }
  });
}

// сохранение домена роутера
async function saveRouterDomain() {
  const domain = routerDomainInput.value.trim();
  
  if (!domain) {
    showDomainStatus('Введите домен роутера', 'error');
    return;
  }

  // валидация домена
  if (!isValidDomain(domain)) {
    showDomainStatus('Некорректный формат домена', 'error');
    return;
  }

  try {
    await chrome.storage.local.set({ routerDomain: domain });
    showDomainStatus('Домен сохранен', 'success');
    setTimeout(() => {
      domainStatus.textContent = '';
    }, 2000);
  } catch (error) {
    console.error('Ошибка сохранения домена:', error);
    showDomainStatus('Ошибка сохранения', 'error');
  }
}

// валидация домена
function isValidDomain(domain) {
  const domainRegex = /^([a-zA-Z0-9]([a-zA-Z0-9\-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/;
  return domainRegex.test(domain);
}

// показать статус сохранения домена
function showDomainStatus(message, type) {
  domainStatus.textContent = message;
  domainStatus.className = `status-message ${type}`;
}

// получение IP адресов домена
async function fetchDomainIPs() {
  if (!currentDomain) {
    showError('Не удалось определить текущий домен');
    return;
  }

  // сброс состояния
  hideError();
  fetchIpsBtn.disabled = true;
  saveBatBtn.disabled = true;
  saveBatBtn.classList.add('hidden');
  resultInfo.classList.add('hidden');
  progress.classList.remove('hidden');
  progressText.textContent = 'Получение IP адресов...';
  ipAddresses = [];
  batContent = '';

  try {
    // отправка сообщения в background script
    const response = await chrome.runtime.sendMessage({
      action: 'fetchIPs',
      domain: currentDomain
    });

    if (response.success) {
      ipAddresses = response.ips;
      
      if (ipAddresses.length === 0) {
        showError('IP адреса не найдены для данного домена');
        progress.classList.add('hidden');
        fetchIpsBtn.disabled = false;
        return;
      }

      // формирование BAT файла
      batContent = generateBatFile(ipAddresses, currentDomain);
      
      // показать результат
      ipCount.textContent = ipAddresses.length;
      resultInfo.classList.remove('hidden');
      saveBatBtn.disabled = false;
      saveBatBtn.classList.remove('hidden');
      progress.classList.add('hidden');
      fetchIpsBtn.disabled = false;
    } else {
      showError(response.error || 'Ошибка при получении IP адресов');
      progress.classList.add('hidden');
      fetchIpsBtn.disabled = false;
    }
  } catch (error) {
    console.error('Ошибка получения IP:', error);
    showError('Ошибка при получении IP адресов: ' + error.message);
    progress.classList.add('hidden');
    fetchIpsBtn.disabled = false;
  }
}

// генерим BAT файл
function generateBatFile(ips, domain) {
  const lines = [];
  
  // фильтруем только IPv4 адреса, так как команда route ADD работает только с IPv4
  // IPv6 адреса игнорируем, так как для них нужна другая команда (netsh interface ipv6)
  const ipv4Addresses = ips.filter(ip => !ip.includes(':'));
  
  for (const ip of ipv4Addresses) {
    const { network, mask } = calculateNetworkAndMask(ip);
    lines.push(`route ADD ${network} MASK ${mask} 0.0.0.0`);
  }
  
  return lines.join('\n');
}

// получаем сети и маски из IP адреса (только для IPv4)
function calculateNetworkAndMask(ip) {
  // проверяем, что это IPv4 (не содержит :)
  if (ip.includes(':')) {
    // IPv6 адреса не должны попадать сюда, но на всякий случай
    return null;
  }
  // IPv4 - используем host route (/32) для точной маршрутизации конкретного IP адреса
  return { network: ip, mask: '255.255.255.255' }; // /32 - host route
}

// сохранение BAT файла
async function saveBatFile() {
  if (!batContent) {
    showError('BAT файл не сформирован');
    return;
  }

  try {
    const filename = `!${currentDomain.replace(/\./g, '_')}.bat`;
    const blob = new Blob([batContent], { type: 'application/x-msdownload' });
    const blobUrl = URL.createObjectURL(blob);
    
    // chrome.downloads API для отслеживания завершения загрузки
    const downloadId = await chrome.downloads.download({
      url: blobUrl,
      filename: filename,
      saveAs: true
    });

    // сообщение в background script для отслеживания загрузки
    chrome.runtime.sendMessage({
      action: 'trackDownload',
      downloadId: downloadId,
      routerDomain: (await chrome.storage.local.get(['routerDomain'])).routerDomain
    });

    // освобождаем URL после небольшой задержки
    setTimeout(() => {
      URL.revokeObjectURL(blobUrl);
    }, 1000);
  } catch (error) {
    console.error('Ошибка сохранения файла:', error);
    showError('Ошибка при сохранении файла: ' + error.message);
  }
}

// редирект на страницу роутера Keenetic
async function redirectToRouter() {
  try {
    const result = await chrome.storage.local.get(['routerDomain']);
    if (result.routerDomain) {
      const routerUrl = `https://${result.routerDomain}/staticRoutes`;
      await chrome.tabs.create({ url: routerUrl });
    }
  } catch (error) {
    console.error('Ошибка редиректа:', error);
  }
}

// показать ошибку
function showError(message) {
  errorMessage.textContent = message;
  errorMessage.classList.remove('hidden');
}

// скрыть ошибку
function hideError() {
  errorMessage.classList.add('hidden');
  errorMessage.textContent = '';
}

