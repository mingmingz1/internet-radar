
const fs = require('fs');
// 默认补到今天；可传日期覆盖：node scripts/add-media-tools.cjs 2026-12-07
const dateArg = process.argv[2] || new Date().toISOString().slice(0, 10);
const p = 'data/history/' + dateArg + '.json';
const d = JSON.parse(fs.readFileSync(p, 'utf8'));

const tools = [
  {
    fullName: 'mpv-player/mpv', name: 'mpv', url: 'https://github.com/mpv-player/mpv', homepage: 'https://mpv.io',
    description: '🎥 Command line media player', stars: 38473, forks: 3722, language: 'C',
    topics: ['audio','c','ffmpeg','mplayer','mpv','multimedia'], license: '',
    owner: 'mpv-player', avatar: 'https://avatars.githubusercontent.com/u/2550273?v=4',
    summZh: 'mpv：基于 FFmpeg 的轻量高画质播放器，能播放几乎所有格式（4K、HDR、字幕、蓝光）。没有花哨界面但性能极强，是很多高级播放器的底层内核。'
  },
  {
    fullName: 'yt-dlp/yt-dlp', name: 'yt-dlp', url: 'https://github.com/yt-dlp/yt-dlp', homepage: '',
    description: 'A feature-rich command-line audio/video downloader', stars: 213441, forks: 18969, language: 'Python',
    topics: ['cli','downloader','python','sponsorblock','youtube-dl','youtube-downloader'], license: 'Unlicense',
    owner: 'yt-dlp', avatar: 'https://avatars.githubusercontent.com/u/79589310?v=4',
    summZh: 'yt-dlp：最强的命令行视频下载器，支持 1000+ 网站（YouTube、B站、Twitter 等），能选清晰度、只下音频、下载字幕和封面。youtube-dl 的活跃继任者。'
  },
  {
    fullName: 'aria2/aria2', name: 'aria2', url: 'https://github.com/aria2/aria2', homepage: 'https://aria2.github.io/',
    description: 'Lightweight multi-protocol & multi-source, cross platform download utility', stars: 43736, forks: 3962, language: 'C++',
    topics: ['bittorrent','cpp11','download','ftp','http','metalink'], license: 'GPL-2.0',
    owner: 'aria2', avatar: 'https://avatars.githubusercontent.com/u/13545224?v=4',
    summZh: 'aria2：多线程高速下载器，支持 HTTP/FTP/BT/磁力链，把一个文件拆成多段并发下载，速度能翻几倍。命令行工具，常被其他下载器当内核用。'
  },
  {
    fullName: 'qbittorrent/qBittorrent', name: 'qBittorrent', url: 'https://github.com/qbittorrent/qBittorrent', homepage: 'https://www.qbittorrent.org',
    description: 'qBittorrent BitTorrent client', stars: 42268, forks: 5045, language: 'C++',
    topics: ['bittorrent','bittorrent-client','c-plus-plus','crossplatform','torrent','torrent-client'], license: '',
    owner: 'qbittorrent', avatar: 'https://avatars.githubusercontent.com/u/2131270?v=4',
    summZh: 'qBittorrent：开源 BT 下载客户端，界面干净无广告、不带捆绑，支持磁力链、RSS 订阅、限速和远程 Web 控制。替代 µTorrent 的首选。'
  }
];

const now = new Date().toISOString();
let added = 0;
for (const t of tools) {
  if (d.items.some(function (i) { return i.fullName === t.fullName; })) continue;
  const item = {
    kind: 'repo', module: 'devtools', repo: t.name, title: t.name, fullName: t.fullName,
    url: t.url, homepage: t.homepage, description: t.description,
    stars: t.stars, forks: t.forks, issues: 0, language: t.language,
    topics: t.topics, license: t.license, pushedAt: '2026-12-06T17:00:00Z',
    createdAt: '2015-01-01T00:00:00Z', updatedAt: now, ownerAvatar: t.avatar,
    source: 'GitHub', fresh: false, repoAge: 900, velocity: 0,
    id: 'media-' + t.name.toLowerCase().replace(/[^a-z0-9]/g, ''),
    summary: t.description, score: 0.9, baseScore: 0.9,
    firstSeen: dateArg, ageDays: 0, generatedAt: now, isNewToday: true,
    starVelocity: 0, tags: ['播放器', '下载', '影音'],
    importance: 'high', importanceSignals: ['手动补充：影音工具专题'],
    summaryZh: t.summZh, translated: true, summaryQuality: 'manual',
    curated: true, curatedReason: '影音工具专题补充'
  };
  d.items.push(item);
  added++;
}

d.stats.total = d.items.length;
d.stats.repos = d.items.filter(function (i) { return i.kind === 'repo'; }).length;
d.stats.articles = d.items.filter(function (i) { return i.kind === 'article'; }).length;
d.stats.byModule.devtools = (d.stats.byModule.devtools || 0) + added;

fs.writeFileSync(p, JSON.stringify(d, null, 2));
console.log('added:', added, '| total:', d.stats.total, '| devtools:', d.stats.byModule.devtools);
