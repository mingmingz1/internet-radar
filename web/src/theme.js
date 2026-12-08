// 模块主题色：与 config/modules.json 的 color 对应，另加渐变
export const MODULE_THEME = {
  hot:      { color: '#b3402a', grad: '#b3402a' },
  ai:       { color: '#6d5aa8', grad: '#6d5aa8' },
  dsh:      { color: '#176b75', grad: '#176b75' },
  devtools: { color: '#3f6f9e', grad: '#3f6f9e' },
  ppt:      { color: '#a5556f', grad: '#a5556f' },
  office:   { color: '#2f7d5c', grad: '#2f7d5c' },
  javaweb:  { color: '#a34a4a', grad: '#a34a4a' },
  tech:     { color: '#5a678f', grad: '#5a678f' }
};

export function moduleColor(key) {
  return (MODULE_THEME[key] && MODULE_THEME[key].color) || '#8b93a7';
}
export function moduleGrad(key) {
  return (MODULE_THEME[key] && MODULE_THEME[key].grad) || 'linear-gradient(135deg,#8b93a7,#a8b0c2)';
}
