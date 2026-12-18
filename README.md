# Drift — веб-версия (PWA)

Музыкальный плеер на основе SoundCloud API: поиск, миксы дня, подборки под настроение, рекомендации, свои плейлисты, синхронный текст песен и офлайн для своих аудиофайлов.

**Открыть:** https://srojdest-cloud.github.io/Music/

## Установка на iPhone
1. Открой ссылку в Safari → «Поделиться» → «На экран „Домой“».
2. Запусти Drift с иконки, введи Client ID и Client Secret своего приложения SoundCloud (soundcloud.com/you/apps).
3. В настройках приложения SoundCloud укажи Redirect URI: `https://srojdest-cloud.github.io/Music/`

Ключи хранятся только на устройстве, в этом репозитории их нет.

## Прокси (если браузеру не дают обратиться к SoundCloud напрямую)
Создай бесплатный Cloudflare Worker с кодом из `proxy/worker.js` и вставь его адрес в Drift → Настройки → Прокси.
