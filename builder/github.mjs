const API = process.env.GITHUB_API_URL ?? 'https://api.github.com';
const LIMIT_MS = 120_000;
const PAGE_SIZE = 100;

export class GitHub {
  constructor({ repository, token, api = API }) {
    this.repository = repository;
    this.token = token;
    this.api = api;
  }

  async send(method, path, { body, content, accept = 'application/vnd.github+json', missingIsFine = false } = {}) {
    const address = path.startsWith('http') ? path : `${this.api}${path}`;
    const response = await fetch(address, {
      method,
      signal: AbortSignal.timeout(LIMIT_MS),
      headers: {
        accept,
        'user-agent': 'unified-library-builds',
        'x-github-api-version': '2022-11-28',
        ...(this.token && { authorization: `Bearer ${this.token}` }),
        ...(content && { 'content-type': 'application/octet-stream' }),
      },
      body: content ?? (body && JSON.stringify(body)),
    });
    if (response.status === 404 && missingIsFine) return undefined;
    if (!response.ok) throw new Error(`${method} ${address} answered ${response.status}: ${(await response.text()).slice(0, 500)}`);
    return response;
  }

  async json(method, path, options) {
    const response = await this.send(method, path, options);
    return response && response.status !== 204 ? response.json() : undefined;
  }

  ours(path) {
    return `/repos/${this.repository}${path}`;
  }

  async everyPage(path) {
    const found = [];
    for (let page = 1; ; page++) {
      const separator = path.includes('?') ? '&' : '?';
      const items = await this.json('GET', `${path}${separator}per_page=${PAGE_SIZE}&page=${page}`);
      found.push(...items);
      if (items.length < PAGE_SIZE) return found;
    }
  }

  newestReleases(repository) {
    return this.json('GET', `/repos/${repository}/releases?per_page=${PAGE_SIZE}`);
  }

  releaseByTag(tag) {
    return this.json('GET', this.ours(`/releases/tags/${tag}`), { missingIsFine: true });
  }

  async assetText(release, name) {
    const asset = release?.assets.find((each) => each.name === name);
    if (!asset) return undefined;
    const response = await this.send('GET', this.ours(`/releases/assets/${asset.id}`), { accept: 'application/octet-stream' });
    return response.text();
  }

  async replaceAsset(release, name, content) {
    const old = release.assets.find((each) => each.name === name);
    if (old) await this.send('DELETE', this.ours(`/releases/assets/${old.id}`));
    const upload = release.upload_url.replace(/\{.*$/, '');
    await this.send('POST', `${upload}?name=${encodeURIComponent(name)}`, { content });
  }
}
