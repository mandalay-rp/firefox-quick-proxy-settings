# quick-proxy-settings — план и фактическая реализация

## 1. Цель

Расширение Firefox `quick-proxy-settings` (`quick-proxy-settings@dalay.local`) для быстрого переключения **встроенных настроек прокси Firefox** через профили, попап и горячие клавиши. Расширение не является прокси/VPN и не проверяет доступность прокси: оно только вызывает `browser.proxy.settings.set()` / `clear()` для реальных настроек браузера.

Ключевые ограничения, принятые при проектировании:

- Не трогать настройки прокси при установке и обновлении: `activeProfileId: null`, пустой бейдж, исходные prefs браузера сохраняются.
- Для изменения `proxy.settings` Firefox требует доступ к приватным окнам; без него показывать онбординг и ошибку `no-private-access`, не меняя prefs.
- Пока расширение управляет прокси, Firefox считает его контролирующим; `clear()` снимает захват и возвращает настройки, которые были до захвата.
- При старте переприменять профиль только если расширение всё ещё контролирует прокси или может заново установить контроль; при чужом контроле/политике сбрасывать активный профиль.
- Ошибки `proxy.onError` → уведомление + бейдж `!`.
- Локали ru/en, `default_locale: "ru"`, интерфейс и ответы пользователю на русском.
- Временные файлы — в `/tmp/opencode`.

## 2. Архитектура

- **Manifest V3**, фоновая страница-модуль: `"background": { "scripts": ["background.js"], "type": "module" }`.
- Разрешения: `proxy`, `storage`, `notifications`. Команды: `_execute_action` (`Alt+Shift+P`), `next-profile` (`Alt+Shift+S`).
- Точки входа UI: `popup/index.html`, `options/index.html`, `onboarding/index.html`, `options_ui` открывается во вкладке.
- Иконки 16/32/48/96 px генерируются скриптом `scripts/generate_icons.py` (только стандартная библиотека Python), исходники — в `icons/`.
- Все изменения состояния идут через последовательную очередь `serial()` в `background.js`, чтобы события (`onChange`, клики, hotkey) не перемешивались.
- UI общается с фоном через `browser.runtime.sendMessage`: `getState`, `apply`, `clear`, `saveProfile`, `deleteProfile`, `moveProfile`, `checkAccess`; фон рассылает `stateChanged`.
- Локализация: `lib/i18n.js` (`t`, `localizeDocument`) по атрибутам `data-i18n`, `data-i18n-title`, `data-i18n-aria-label`, `data-i18n-placeholder`, `data-i18n-doc-title`; inline-скриптов и inline-стилей нет, только ES-модули.

### Файлы

```
manifest.json
background.js
package.json
lib/constants.js, model.js, i18n.js, store.js, summary.js, status-ui.js
_locales/ru/messages.json, _locales/en/messages.json
styles/common.css
popup/index.html, popup.css, popup.js
options/index.html, options.css, options.js
onboarding/index.html, onboarding.css, onboarding.js
scripts/generate_icons.py
icons/icon-{16,32,48,96}.png
tests/model.test.mjs, tests/locales.test.mjs
README.md
firefox_proxy_quick_settings.md
```

## 3. Модель данных

`browser.storage.local`:

- `state`: `{ schemaVersion: 1, activeProfileId: string | null, profiles: Profile[] }`.
- `lastError`: `{ code: "no-private-access" | "pac-error" | "set-failed", detail?: string, time: number } | null` (отсутствует после успешного применения/сброса).

Профиль: `{ id, name, badge, color, settings }`. В `settings` хранится только то, что нужно выбранному режиму:

- `{ proxyType: "none" | "system" | "autoDetect" }`;
- `{ proxyType: "manual", http, httpProxyAll, socks, socksVersion, proxyDNS, passthrough, autoLogin }`;
- `{ proxyType: "autoConfig", autoConfigUrl, autoLogin }`.

Стартовые профили:

| id | Название (ru) | Бейдж | Режим |
|---|---|---|---|
| `direct` | Без прокси | `OFF` | `none` |
| `system` | Системный | `SYS` | `system` |
| `autodetect` | Автоопределение (WPAD) | `WPD` | `autoDetect` |

Валидация и нормализация (`lib/model.js`):

- название обрезается и схлопывает пробелы, до 60 символов;
- метка 1–4 символа без пробелов/управляющих символов;
- цвет — `#rrggbb` (приводится к нижнему регистру);
- `manual`: обязателен хотя бы один из `http`/`socks`; формат `host:port`, порт 1–65535, IPv6 только в `[скобках]`; `httpProxyAll` имеет смысл только при заданном `http`; для SOCKS v4 `proxyDNS` принудительно `false`; `passthrough` нормализуется через запятую;
- `autoConfig`: URL обязателен, только `http:`/`https:`;
- `normalizeState` отбрасывает повреждённые профили, чинит дубли id и невалидный `activeProfileId`, при пустом списке возвращает стартовые профили.

## 4. Поведение фона

### Применение профиля (`applyProfileNow`)

1. Загрузить состояние с реконсиляцией (`loadReconciled`): если `activeProfileId` задан, а `levelOfControl !== "controlled_by_this_extension"`, сбросить активный профиль.
2. Проверить профиль, доступ к приватным окнам (иначе `lastError = no-private-access`, уведомление, ошибка), конфликт (`controlled_by_other_extensions` → `conflict`) и политику (`not_controllable` → `not-controllable`).
3. Вызвать `browser.proxy.settings.set({ value: profile.settings })`. При повторном применении активного PAC-профиля с тем же URL сначала выполняется `clear()`, затем `set()`, чтобы Firefox заново загрузил PAC-файл (иначе `set` с тем же значением — no-op).
4. Проверить, что `levelOfControl === "controlled_by_this_extension"`. Если да — сохранить `activeProfileId`, очистить `lastError` и уведомления, опубликовать состояние. Если нет — вернуть `conflict`/`not-controllable`/`set-failed`, для `set-failed` записать ошибку и показать уведомление.

### Сброс (`handleClear`)

Вызвать `proxy.settings.clear({})`, сбросить `activeProfileId` в `null`, проверить, что контроль снят; при неудаче — `set-failed` с уведомлением, иначе очистить ошибку и уведомление.

### Старт и установка

- `onInstalled`: не менять prefs; при первом install без доступа к приватным окнам открыть онбординг; сбросить `activeProfileId`, если расширение не контролирует прокси.
- `onStartup`: если есть валидный активный профиль и `levelOfControl === "controllable_by_this_extension"` — переприменить его (при ошибке сбросить активный); если `controlled_by_this_extension` — оставить; если контроль чужой/запрещён — сбросить активный; если контролируем без активного профиля — вызвать `clear()`.
- `proxy.settings.onChange` → `reconcileFromProxy`: сбросить активный профиль и (кроме `no-private-access`) `lastError`, если контроль потерян; обновить UI и бейдж.
- `proxy.onError` → `handleProxyError`: сохранить `lastError = { code: "pac-error", detail }`, показать уведомление (с троттлингом по тексту/времени), обновить бейдж.

### Бейдж, заголовок и уведомления

Приоритет: конфликт/`not_controllable` (`!`, янтарный `#b45309`) → ошибка (`!`, красный `#d70022`) → активный профиль (метка, цвет профиля, контрастный цвет текста) → пусто. Заголовок иконки: `quick-proxy-settings`, `Имя профиля — quick-proxy-settings` или строка статуса.

Клик по уведомлению: об ошибке доступа — онбординг; об ошибке прокси — настройки, если доступ уже есть, иначе онбординг. Кнопки в уведомлениях не используются: `notifications.onButtonClicked` в Firefox не реализован, поэтому уведомления сделаны кликабельными целиком.

### Горячая клавиша и действия

- `_execute_action` открывает попап.
- `next-profile`: при отсутствии активного профиля применяет первый, иначе следующий по кругу (ошибки конфликта/блокировки показывают уведомление).
- Редактирование активного профиля сразу переприменяет его.
- Удаление активного профиля переключает на `direct` (или первый оставшийся); последний профиль удалить нельзя (`last_profile`); удаление неизвестного — `profile_not_found`.

## 5. UI

- **Попап**: баннеры статуса (конфликт, блокировка, нет доступа, ошибка с деталями), активный профиль, список профилей с бейджем/названием/описанием, кнопка сброса (неактивна, когда расширение не управляет прокси), кнопка настроек. Кнопка в баннере «нет доступа» открывает онбординг.
- **Настройки**: список с перемещением `↑`/`↓`, редактированием и удалением (с подтверждением), форма нового/редактируемого профиля с динамическими группами полей по режиму, клиентская валидация теми же правилами + отображение ошибок у полей и тостами, фокус на первом проблемном поле. При внешнем удалении редактируемого профиля редактор закрывается.
- **Онбординг**: объяснение, зачем нужен доступ к приватным окнам; кнопка открытия `about:addons` с fallback-сообщением при ошибке; кнопка «Проверить снова» (`checkAccess`), баннер успеха и результат проверки.

## 6. Manifest и AMO

- `manifest_version: 3`, `default_locale: "ru"`, `name`/`description` через `__MSG_*__`.
- `browser_specific_settings.gecko.id = "quick-proxy-settings@dalay.local"`.
- `browser_specific_settings.gecko.strict_min_version = "142.0"` — требуется для `data_collection_permissions`; проверено на Firefox ESR 153.8.0.
- `browser_specific_settings.gecko.data_collection_permissions.required = ["none"]` — без предупреждений `web-ext lint` и по требованиям AMO.
- `package.json` с `"type": "module"`, скриптами `test`, `lint`, `start`, `build`, `icons` и `webExt.ignoreFiles` для исключения служебных файлов из сборки.

## 7. Тестирование и проверки

- Unit-тесты (`npm test`, 17 тестов): `tests/model.test.mjs` (валидация, нормализация, CRUD, перестановка, цикл, контрастный цвет) и `tests/locales.test.mjs` (паритет ключей ru/en, наличие обязательных строк).
- `web-ext lint --source-dir .`: 0 errors, 0 warnings, 0 notices.
- Интеграционная проверка в Firefox ESR 153.8.0 через Marionette (временное дополнение, headless): 227 проверок. Покрыты:
  - установка: онбординг открыт, `activeProfileId: null`, бейдж пуст, prefs `network.proxy.*` не изменены;
  - попытка применения без доступа: `no-private-access`, бейдж `!` красный, prefs не изменены;
  - выдача доступа к приватным окнам + перезагрузка: ошибка и бейдж очищены, онбординг не открывается повторно;
  - применение `direct`/`system`/`autodetect`: `proxy.settings.get().value`, prefs, бейдж/цвет/заголовок;
  - создание/валидация/применение/редактирование ручного профиля (HTTP+HTTPS, SOCKS v5/v4, passthrough, proxyDNS, autoLogin), переприменение активного;
  - PAC: успешная загрузка локального PAC-файла, перезагрузка PAC при повторном применении (clear+set), валидация URL, обработка `proxy-error` (сохранение `lastError`, бейдж `!`, вызов уведомления без ошибок, снятие ошибки успешным применением);
  - `clear()`: снятие контроля, возврат prefs к исходным, пустой бейдж;
  - перестановка, удаление активного/неактивного/неизвестного/последнего профиля;
  - UI настроек (форма, переключение режимов, клиентская валидация, сохранение, отмена, тосты) и попапа (применение, переприменение, сброс, баннеры, активный профиль), онбординга (проверка доступа).
- `web-ext build --overwrite-dest` собирает архив в `web-ext-artifacts/`.

## 8. Внесённые изменения и отличия от первоначального плана

1. **Структура в корне репозитория.** Файлы расширения лежат в корне `/home/dalay/Desktop/ff_quick_proxy_settings`, а не в отдельной подпапке; служебные файлы (`tests/`, `scripts/`, `README.md`, `firefox_proxy_quick_settings.md`, `package.json`) исключены из сборки через `webExt.ignoreFiles`.
2. **Требования AMO.** Добавлены `data_collection_permissions.required: ["none"]` и `strict_min_version: "142.0"` — без них `web-ext lint` выдавал предупреждения; локальный ESR 153.8 и целевой Firefox подходят.
3. **Уведомления без кнопок.** Первоначально планировались кнопки действий в уведомлениях, но `notifications.onButtonClicked` в Firefox не реализован (предупреждение в консоли). Кнопки и их строки локализации удалены; действие выполняется по клику на уведомление (`notifications.onClicked`).
4. **Ошибки PAC.** В Firefox событие `proxy-error`/`proxy.onError` генерируется только фильтром `proxy.onRequest`, а не менеджером PAC для `proxy.settings`: при недоступном/битом PAC-файле Firefox пишет ошибку в консоль и уходит в DIRECT, не вызывая `proxy.onError`. Обработчик `proxy.onError` в расширении сохранён и протестирован эмуляцией события `proxy-error`; это ограничение платформы задокументировано в README.
5. **Перезагрузка PAC.** Добавлено принудительное `clear()` + `set()` при повторном применении активного PAC-профиля с тем же URL, так как обычный `set()` с неизменившимся значением не перезагружает PAC-файл.
6. **Генерация иконок.** Вместо внешних инструментов (PIL/ImageMagick/rsvg отсутствуют) написан `scripts/generate_icons.py` на чистом Python (stdlib: `struct`, `zlib`) с суперсэмплингом.
7. **Формат тестов.** В `package.json` используется `node --test tests/*.test.mjs`, потому что Node 24 не принимает каталог `tests/` как путь; добавлен `"type": "module"` для ES-модулей в тестах и фоне.
8. **Обновление активного PAC.** Повторное применение активного PAC-профиля теперь действительно перезагружает PAC (см. п. 5); в README и подсказке формы это отражено.
9. **Удалены неиспользуемые строки локализации** `notifyAccessButton` и `notifyErrorButton` после отказа от кнопок в уведомлениях.
