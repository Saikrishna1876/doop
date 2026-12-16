import type { Catalog } from '..'

export const fonts: Catalog['fonts'] = {
  title: 'Шрифты',
  descriptionWorkspace: 'Фирменные шрифты для всех холстов пространства.',
  descriptionPersonal: 'Ваши шрифты для личных холстов.',
  descriptionRest:
    'Они появятся в меню шрифтов панели «Дизайн». Агенты получат указание использовать их на этих холстах. Шрифт встраивается во фрейм и сохраняется на снимках и при экспорте.',
  upload: 'Загрузить',
  uploadButton: 'Загрузить шрифты',
  uploading: 'Загрузка…',
  chooseFiles: 'Выберите файлы шрифтов',
  loading: 'Загрузка…',
  emptyTitle: 'Шрифтов пока нет',
  emptyPersonal:
    'Загрузите файлы или перетащите их сюда. Шрифты появятся в панели «Дизайн» на личных холстах. TTF, OTF, WOFF и WOFF2 до 10 МБ каждый, одно начертание на файл.',
  emptyWorkspace:
    'Загрузите фирменные шрифты или перетащите их сюда. Они появятся в панели «Дизайн» у всех участников пространства. TTF, OTF, WOFF и WOFF2 до 10 МБ каждый, одно начертание на файл.',
  fileRules: 'TTF, OTF, WOFF или WOFF2 до 10 МБ каждый',
  dropNotFonts: 'Можно добавить только TTF, OTF, WOFF и WOFF2.',
  families: {
    one: '{count} семейство',
    few: '{count} семейства',
    many: '{count} семейств',
    other: '{count} семейства',
  },
  files: { one: '{count} файл', few: '{count} файла', many: '{count} файлов', other: '{count} файла' },
  summary: '{families}, {files}',
  preview: 'Съешь ещё этих мягких французских булок, да выпей чаю',
  removeFace: 'Удалить {family} {face}',
  removeTitle: 'Удалить {family} {face}?',
  removeDescription: 'Начертание исчезнет из меню и подсказок агентам. В готовых фреймах оно сохранится.',
  removeFamily: 'Удалить семейство',
  removeFamilyTitle: {
    one: 'Удалить {family} со всеми начертаниями ({count})?',
    other: 'Удалить {family} со всеми начертаниями ({count})?',
  },
  removeFamilyDescription: 'Все начертания исчезнут из меню и подсказок агентам. В готовых фреймах они сохранятся.',
  remove: 'Удалить',
  loadFailed: 'Не удалось загрузить библиотеку шрифтов',
  uploadFailed: 'ошибка загрузки',
  tooLarge: 'Размер {name} превышает 10 МБ',
  removeFailed: 'Не удалось удалить шрифт',
  addLocal: 'Добавить с компьютера',
  addLocalFontTitle: 'Добавить {name} в библиотеку?',
  addLocalFontsTitle: 'Добавить шрифты с компьютера ({count})?',
  addLocalDescription:
    'Шрифт станет доступен всем пользователям библиотеки и попадёт в снимки и экспорт фреймов. Лицензии системных шрифтов и шрифтов для одного устройства часто допускают лишь личное использование. Проверьте лицензию перед публикацией. Doop этого не делает.',
  addLocalConfirm: 'Добавить шрифты',
  localSkipped: {
    one: 'Пропущено — {names}. Нужны отдельные файлы TTF, OTF, WOFF или WOFF2.',
    other: 'Пропущено — {names}. Нужны отдельные файлы TTF, OTF, WOFF или WOFF2.',
  },
  localTooLarge: {
    one: 'Пропущено из-за размера свыше 10 МБ — {names}.',
    other: 'Пропущено из-за размера свыше 10 МБ — {names}.',
  },
  localReadFailed: 'Не удалось прочитать {name} на этом компьютере',
}
