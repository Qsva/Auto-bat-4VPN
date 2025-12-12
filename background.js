
// Обработка сообщений от popup
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'fetchIPs') {
    fetchDomainIPs(request.domain)
      .then(ips => {
        sendResponse({ success: true, ips });
      })
      .catch(error => {
        console.error('Ошибка получения IP:', error);
        sendResponse({ success: false, error: error.message });
      });
    return true;
  }
  
  if (request.action === 'trackDownload') {
    // отслеживаем завершение загрузки
    trackDownloadCompletion(request.downloadId, request.routerDomain);
    sendResponse({ success: true });
    return true;
  }
});

// отслеживание завершения загрузки и редирект
function trackDownloadCompletion(downloadId, routerDomain) {
  let redirectDone = false;
  
  const checkDownload = (downloadDelta) => {
    // проверяем, что это наша загрузка и изменилось состояние
    if (downloadDelta.id === downloadId && downloadDelta.state) {
      const newState = downloadDelta.state.current;
      
      if (newState === 'complete' && !redirectDone) {
        // загрузка завершена - делаем редирект
        redirectDone = true;
        if (routerDomain) {
          const routerUrl = `https://${routerDomain}/staticRoutes`;
          chrome.tabs.create({ url: routerUrl });
        }
        // удаляем слушатель после завершения
        chrome.downloads.onChanged.removeListener(checkDownload);
      } else if (newState === 'interrupted') {
        // загрузка прервана - удаляем слушатель
        chrome.downloads.onChanged.removeListener(checkDownload);
      }
    }
  };

  // добавляем слушатель изменений загрузки
  chrome.downloads.onChanged.addListener(checkDownload);
  
  // проверяем текущий статус периодически (на случай если событие пропущено)
  const checkInterval = setInterval(() => {
    chrome.downloads.search({ id: downloadId }, (results) => {
      if (results.length > 0) {
        const downloadItem = results[0];
        if (downloadItem.state === 'complete' && !redirectDone) {
          redirectDone = true;
          clearInterval(checkInterval);
          chrome.downloads.onChanged.removeListener(checkDownload);
          if (routerDomain) {
            const routerUrl = `https://${routerDomain}/staticRoutes`;
            chrome.tabs.create({ url: routerUrl });
          }
        } else if (downloadItem.state === 'interrupted' || downloadItem.state === 'complete') {
          clearInterval(checkInterval);
          chrome.downloads.onChanged.removeListener(checkDownload);
        }
      }
    });
  }, 500);
  
  // останавливаем проверку через 30 секунд
  setTimeout(() => {
    clearInterval(checkInterval);
    chrome.downloads.onChanged.removeListener(checkDownload);
  }, 30000);
}

// получение всех IP адресов домена через DNS over HTTPS
async function fetchDomainIPs(domain, visitedDomains = new Set()) {
  const ips = new Set();
  
  // защита от циклических CNAME записей
  if (visitedDomains.has(domain.toLowerCase())) {
    return [];
  }
  visitedDomains.add(domain.toLowerCase());
  
  try {
    // получение A записей (IPv4)
    const aRecords = await fetchDNSRecords(domain, 'A');
    if (aRecords && aRecords.Answer) {
      aRecords.Answer.forEach(record => {
        if (record.type === 1) {
          ips.add(record.data);
        }
      });
    }

    // получение AAAA записей (IPv6)
    const aaaaRecords = await fetchDNSRecords(domain, 'AAAA');
    if (aaaaRecords && aaaaRecords.Answer) {
      aaaaRecords.Answer.forEach(record => {
        if (record.type === 28) {
          ips.add(record.data);
        }
      });
    }

    // если прямых A/AAAA записей нет, проверяем CNAME и рекурсивно получаем IP
    // также проверяем CNAME даже если есть прямые записи, так как CNAME может указывать на дополнительные IP
    const cnameRecords = await fetchDNSRecords(domain, 'CNAME');
    if (cnameRecords && cnameRecords.Answer) {
      for (const record of cnameRecords.Answer) {
        if (record.type === 5) { // CNAME record
          const cnameDomain = record.data.replace(/\.$/, ''); // Убираем точку в конце если есть
          const cnameIPs = await fetchDomainIPs(cnameDomain, new Set(visitedDomains));
          cnameIPs.forEach(ip => ips.add(ip));
        }
      }
    }

    // не проверяем поддомены автоматически - получаем только IP адреса для конкретного домена
    // пользователь должен перейти на нужный домен/поддомен, для которого нужны маршруты

    return Array.from(ips);
  } catch (error) {
    console.error('Ошибка получения IP адресов:', error);
    return Array.from(ips);
  }
}

// запрос DNS записей через Google DNS over HTTPS
async function fetchDNSRecords(domain, type) {
  const typeMap = {
    'A': 1,
    'AAAA': 28,
    'CNAME': 5
  };
  
  const queryType = typeMap[type] || 1;
  const url = `https://dns.google/resolve?name=${encodeURIComponent(domain)}&type=${queryType}`;

  try {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }
    const data = await response.json();
    return data;
  } catch (error) {
    console.error(`Ошибка DNS запроса для ${domain} (${type}):`, error);
    // пробуем альтернативный DNS сервис (Cloudflare)
    return await fetchDNSRecordsCloudflare(domain, type);
  }
}

// альтернативный DNS сервис (Cloudflare)
async function fetchDNSRecordsCloudflare(domain, type) {
  const typeMap = {
    'A': 'A',
    'AAAA': 'AAAA',
    'CNAME': 'CNAME'
  };

  const queryType = typeMap[type] || 'A';
  const url = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=${queryType}`;

  try {
    const response = await fetch(url, {
      headers: {
        'Accept': 'application/dns-json'
      }
    });
    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }
    const data = await response.json();
    
    // преобразование формата Cloudflare в формат Google DNS
    if (data.Answer) {
      return {
        Answer: data.Answer.map(record => ({
          name: record.name,
          type: type === 'A' ? 1 : type === 'AAAA' ? 28 : 5,
          TTL: record.TTL,
          data: record.data
        }))
      };
    }
    return data;
  } catch (error) {
    console.error(`Ошибка DNS запроса Cloudflare для ${domain} (${type}):`, error);
    throw error;
  }
}

