import type { Catalog } from '..'

export const fonts: Catalog['fonts'] = {
  title: '字体',
  descriptionWorkspace: '供此工作区内所有画布使用的品牌字体。',
  descriptionPersonal: '供个人空间画布使用的专属字体。',
  descriptionRest:
    '它们会出现在“设计”面板的字体菜单中，在这些画布上工作的 Agent 也会被指示优先使用。使用了这些字体的画框会自带字体文件，截图与导出时也能准确渲染。',
  upload: '上传',
  uploadButton: '上传字体',
  uploading: '上传中…',
  chooseFiles: '选择字体文件',
  loading: '加载中…',
  emptyTitle: '暂无字体',
  emptyPersonal:
    '上传字体文件或将其拖放到此卡片上，即可在个人画布的“设计”面板字体菜单中使用。支持 TTF、OTF、WOFF 和 WOFF2 格式，单个文件不超过 10 MB，每个文件对应一种字重或样式。',
  emptyWorkspace:
    '上传品牌字体文件或将其拖放到此卡片上，工作区所有成员即可在“设计”面板字体菜单中使用。支持 TTF、OTF、WOFF 和 WOFF2 格式，单个文件不超过 10 MB，每个文件对应一种字重或样式。',
  fileRules: '支持 TTF、OTF、WOFF 或 WOFF2，单个不超过 10 MB',
  dropNotFonts: '仅支持添加 TTF、OTF、WOFF 和 WOFF2 格式的字体文件。',
  families: { one: '{count} 个字体家族', other: '{count} 个字体家族' },
  files: { one: '{count} 个文件', other: '{count} 个文件' },
  summary: '{families}，{files}',
  preview: '设计让创意触手可及 · The quick brown fox 123',
  removeFace: '移除 {family} {face}',
  removeTitle: '移除 {family} {face}？',
  removeDescription: '该字体将从字体菜单中移除，且不再推荐给 Agent。已使用它的画框仍可正常渲染。',
  removeFamily: '移除字体家族',
  removeFamilyTitle: { one: '移除 {family}？', other: '移除 {family} 及其 {count} 个样式？' },
  removeFamilyDescription: '该家族的所有样式将从字体菜单中移除，且不再推荐给 Agent。已使用它的画框仍可正常渲染。',
  remove: '移除',
  loadFailed: '无法加载字体库',
  uploadFailed: '上传失败',
  tooLarge: '{name} 超过 10 MB 上限',
  removeFailed: '无法移除该字体',
  addLocal: '从本机添加',
  addLocalFontTitle: '将 {name} 添加到此字体库？',
  addLocalFontsTitle: '从本机添加 {count} 个字体？',
  addLocalDescription:
    '使用此字体库的所有人都会获得该字体，使用了它的画框也会在截图与导出时携带该字体。操作系统自带或单机购买的字体通常仅限个人使用，上传共享前请先确认字体授权协议。Doop 不会代为核查授权。',
  addLocalConfirm: '添加字体',
  localSkipped: {
    one: '{names} 不是单个字体文件（TTF、OTF、WOFF 或 WOFF2），已跳过。',
    other: '{names} 不是单个字体文件（TTF、OTF、WOFF 或 WOFF2），已跳过。',
  },
  localTooLarge: {
    one: '{names} 超过 10 MB 上限，已跳过。',
    other: '{names} 超过 10 MB 上限，已跳过。',
  },
  localReadFailed: '无法从本机读取 {name}',
}
