const fs = require('fs');
const path = require('path');
const https = require('https');
const net = require('net');
const { URL } = require('url');

class ProxyManager {
  constructor(config) {
    this.config = config;
    this.proxies = []; // List of proxy objects
    this.proxiesPath = path.resolve(__dirname, config.proxyListPath || './proxies.txt');
    
    this.maxFailures = config.maxConsecutiveFailures || 3;
    this.testTimeoutMs = config.proxyTestTimeoutMs || 5000;
    this.recheckIntervalMs = (config.proxyRecheckIntervalMinutes || 10) * 60 * 1000;
    
    // Load initial proxies
    this.loadProxies();

    // Start background loops
    this.startValidationLoop();
    this.startScrapeLoop();
    this.startStatusLogLoop();
  }

  // Parse a proxy string into structured data
  parseProxy(proxyStr) {
    proxyStr = proxyStr.trim();
    if (!proxyStr || proxyStr.startsWith('#')) return null;

    let protocol = 'http';
    let server = proxyStr;
    let username = undefined;
    let password = undefined;

    // 1. Protocol extraction
    const protoMatch = proxyStr.match(/^([a-zA-Z0-9]+):\/\//);
    if (protoMatch) {
      protocol = protoMatch[1].toLowerCase();
      server = proxyStr.substring(protoMatch[0].length);
    }

    // 2. IP:PORT:USER:PASS format (e.g. 1.2.3.4:8080:user:pass)
    const parts = server.split(':');
    if (parts.length === 4) {
      const ip = parts[0];
      const port = parts[1];
      username = parts[2];
      password = parts[3];
      server = `${ip}:${port}`;
    } else if (server.includes('@')) {
      // 3. User:pass@ip:port format
      const atParts = server.split('@');
      const creds = atParts[0].split(':');
      username = creds[0];
      password = creds[1] || '';
      server = atParts[1];
    }

    return {
      raw: proxyStr,
      parsed: {
        server: `${protocol}://${server}`,
        username,
        password
      },
      status: 'testing', // good, testing, dead
      consecutiveFailures: 0,
      successCount: 0,
      activeConnections: 0,
      lastTested: 0
    };
  }

  // Load proxies from the txt file
  loadProxies() {
    try {
      if (fs.existsSync(this.proxiesPath)) {
        const data = fs.readFileSync(this.proxiesPath, 'utf8');
        const lines = data.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
        
        let loadedCount = 0;
        for (const line of lines) {
          const parsed = this.parseProxy(line);
          if (parsed && !this.proxies.some(p => p.raw === parsed.raw)) {
            this.proxies.push(parsed);
            loadedCount++;
          }
        }
        console.log(`[ProxyManager] Dosyadan ${loadedCount} yeni proxy yüklendi. Toplam havuz: ${this.proxies.length}`);
      } else {
        console.warn(`[ProxyManager] Proxy dosyası bulunamadı: ${this.proxiesPath}`);
      }
    } catch (error) {
      console.error('[ProxyManager] Proxy listesi yüklenirken hata:', error.message);
    }
  }

  // Fetch free proxies from api
  async fetchFreeProxies() {
    console.log('[ProxyManager] Ücretsiz proxy listesi çekiliyor...');
    return new Promise((resolve) => {
      https.get('https://api.proxyscrape.com/v2/?request=getproxies&protocol=http&timeout=8000&country=all&ssl=all&anonymity=all', (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          const list = data.split('\n').map(x => x.trim()).filter(x => x && !x.startsWith('#'));
          resolve(list);
        });
      }).on('error', (err) => {
        console.error('[ProxyManager] Ücretsiz proxy çekilirken hata:', err.message);
        resolve([]);
      });
    });
  }

  // Scrape and add free proxies to pool
  async scrapeAndIntegrate() {
    if (!this.config.useProxy || !this.config.autoScrapeFreeProxies) return;
    
    const freeList = await this.fetchFreeProxies();
    let addedCount = 0;
    
    for (const rawStr of freeList) {
      const parsed = this.parseProxy(rawStr);
      if (parsed && !this.proxies.some(p => p.raw === parsed.raw)) {
        this.proxies.push(parsed);
        addedCount++;
      }
    }
    console.log(`[ProxyManager] Scraped ${freeList.length} proxies. ${addedCount} yeni proxy havuza eklendi (doğrulanıyor...).`);
    
    // Trigger immediate validation of newly added proxies
    this.validatePool();
  }

  // Validate a single proxy using HTTPS CONNECT tunnel test to target host
  testProxy(proxy) {
    return new Promise((resolve) => {
      const parsed = proxy.parsed;
      if (!parsed || !parsed.server) return resolve(false);

      let proxyUrl;
      try {
        proxyUrl = new URL(parsed.server);
      } catch (e) {
        return resolve(false);
      }

      const proxyHost = proxyUrl.hostname;
      const proxyPort = parseInt(proxyUrl.port) || 80;

      // Extract target host and port from targetUrl
      let targetHost = 'pump.fun';
      let targetPort = 443;
      try {
        const tUrl = new URL(this.config.targetUrl);
        targetHost = tUrl.hostname;
        targetPort = tUrl.port ? parseInt(tUrl.port) : (tUrl.protocol === 'https:' ? 443 : 80);
      } catch (e) {
        // Fallback
      }

      const socket = net.connect({ host: proxyHost, port: proxyPort });
      socket.setTimeout(this.testTimeoutMs);

      let resolved = false;
      const done = (success) => {
        if (resolved) return;
        resolved = true;
        socket.destroy();
        resolve(success);
      };

      socket.on('connect', () => {
        // Send HTTPS CONNECT tunnel request
        let req = `CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\n`;
        req += `Host: ${targetHost}:${targetPort}\r\n`;
        if (parsed.username && parsed.password) {
          const auth = Buffer.from(`${parsed.username}:${parsed.password}`).toString('base64');
          req += `Proxy-Authorization: Basic ${auth}\r\n`;
        }
        req += `Proxy-Connection: Keep-Alive\r\n\r\n`;
        socket.write(req);
      });

      socket.on('data', (data) => {
        const resp = data.toString('utf8');
        // A successful CONNECT response starts with HTTP/1.1 200 or HTTP/1.0 200
        if (resp.startsWith('HTTP/') && (resp.includes(' 200') || resp.toLowerCase().includes('connection established'))) {
          done(true);
        } else {
          done(false);
        }
      });

      socket.on('timeout', () => done(false));
      socket.on('error', () => done(false));
    });
  }

  // Validate all proxies with concurrency limit to avoid socket exhausting
  async validatePool() {
    const proxiesToTest = this.proxies.filter(p => p.status === 'testing' || p.status === 'dead' || (Date.now() - p.lastTested > this.recheckIntervalMs));
    if (proxiesToTest.length === 0) return;

    // Run tests in batches of 15
    const batchSize = 15;
    for (let i = 0; i < proxiesToTest.length; i += batchSize) {
      const batch = proxiesToTest.slice(i, i + batchSize);
      await Promise.all(batch.map(async (proxy) => {
        const isAlive = await this.testProxy(proxy);
        proxy.lastTested = Date.now();
        if (isAlive) {
          proxy.status = 'good';
          proxy.consecutiveFailures = 0;
        } else {
          // If it was already working, allow some fail buffer
          proxy.consecutiveFailures++;
          if (proxy.consecutiveFailures >= this.maxFailures) {
            proxy.status = 'dead';
          }
        }
      }));
    }
  }

  // Get the best available proxy (load balanced: least active connections)
  getProxy(slotId) {
    if (!this.config.useProxy || this.proxies.length === 0) {
      return null;
    }

    // Try to get working proxies first
    let candidates = this.proxies.filter(p => p.status === 'good');

    // Fallback to testing proxies if no good ones are available
    if (candidates.length === 0) {
      candidates = this.proxies.filter(p => p.status === 'testing');
    }

    // Ultimate fallback to dead ones just in case
    if (candidates.length === 0) {
      candidates = this.proxies;
    }

    if (candidates.length === 0) return null;

    // Sort by active connections (least active first)
    candidates.sort((a, b) => {
      if (a.activeConnections !== b.activeConnections) {
        return a.activeConnections - b.activeConnections;
      }
      return a.consecutiveFailures - b.consecutiveFailures;
    });

    const chosen = candidates[0];
    chosen.activeConnections++;
    return chosen;
  }

  // Release a proxy and report success or failure
  releaseProxy(proxy, success) {
    if (!proxy) return;
    
    // Find proxy in pool
    const poolProxy = this.proxies.find(p => p.raw === proxy.raw);
    if (!poolProxy) return;

    if (poolProxy.activeConnections > 0) {
      poolProxy.activeConnections--;
    }

    if (success) {
      poolProxy.consecutiveFailures = 0;
      poolProxy.successCount++;
      poolProxy.status = 'good';
    } else {
      poolProxy.consecutiveFailures++;
      if (poolProxy.consecutiveFailures >= this.maxFailures) {
        poolProxy.status = 'dead';
        console.warn(`[ProxyManager] Proxy BLACKLISTED (Sürekli Hata): ${poolProxy.parsed.server}`);
      }
    }
  }

  // Periodic Loops
  startValidationLoop() {
    // Initial validation
    this.validatePool();
    // Re-verify every 1 minute for any testing/dead or outdated proxies
    setInterval(() => this.validatePool(), 60000);
  }

  startScrapeLoop() {
    if (this.config.useProxy && this.config.autoScrapeFreeProxies) {
      // Scrape immediately
      this.scrapeAndIntegrate();
      // Scrape every 15 minutes
      setInterval(() => this.scrapeAndIntegrate(), 15 * 60 * 1000);
    }
  }

  startStatusLogLoop() {
    setInterval(() => {
      const good = this.proxies.filter(p => p.status === 'good').length;
      const testing = this.proxies.filter(p => p.status === 'testing').length;
      const dead = this.proxies.filter(p => p.status === 'dead').length;
      const active = this.proxies.reduce((sum, p) => sum + p.activeConnections, 0);

      console.log(`[ProxyManager Durum] Aktif Bağlantılar: ${active} | İyi: ${good} | Test: ${testing} | Ölü: ${dead} | Toplam Havuz: ${this.proxies.length}`);
    }, 15000);
  }
}

module.exports = ProxyManager;
