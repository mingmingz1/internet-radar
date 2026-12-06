// 模块主题色：与 config/modules.json 的 color 对应，另加渐变
export const MODULE_THEME = {
  hot:      { color: '#ff7a45', grad: 'linear-gradient(135deg,#ff7a45,#ff9a5c)' },
  ai:       { color: '#9d6bff', grad: 'linear-gradient(135deg,#9d6bff,#c084fc)' },
  dsh:      { color: '#22b8cf', grad: 'linear-gradient(135deg,#22b8cf,#3ddbd9)' },
  devtools: { color: '#4d8dff', grad: 'linear-gradient(135deg,#4d8dff,#6ba6ff)' },
  ppt:      { color: '#ff6b9d', grad: 'linear-gradient(135deg,#ff6b9d,#ff8fb3)' },
  office:   { color: '#2ee59d', grad: 'linear-gradient(135deg,#2ee59d,#5cf0b8)' },
  javaweb:  { color: '#ff5c6c', grad: 'linear-gradient(135deg,#ff5c6c,#ff8189)' },
  tech:     { color: '#7c8fff', grad: 'linear-gradient(135deg,#7c8fff,#9fa9ff)' }
};

export function moduleColor(key) {
  return (MODULE_THEME[key] && MODULE_THEME[key].color) || '#8b93a7';
}
export function moduleGrad(key) {
  return (MODULE_THEME[key] && MODULE_THEME[key].grad) || 'linear-gradient(135deg,#8b93a7,#a8b0c2)';
}
