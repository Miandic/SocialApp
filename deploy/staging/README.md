# Тестовый стенд Diffract

- [Сайт](https://diffract.ru)
- [Резервный адрес на время обновления DNS](https://138.124.4.251)
- [Сборки и выкладки в GitHub Actions](https://github.com/Miandic/SocialApp/actions/workflows/staging.yml)

Чтобы выложить текущий коммит, выполни `git push origin HEAD:staging`.
Ветка должна продвигаться обычным push. Если Git сообщает, что в `staging`
появились новые коммиты, сначала подтяни их в свою рабочую ветку.

GitHub Actions собирает бэкенд и фронтенд, поднимает отдельный тестовый стек и
запускает Playwright и тесты MLS. Push в `staging` выкладывает проверенные образы
на VPS. Pull request запускает проверки. Текущий коммит доступен в
[`/revision.txt`](https://diffract.ru/revision.txt).

В нативном MLS-клиенте укажи `https://diffract.ru` в поле сервера
или через переменную окружения `DIFFRACT_API_URL`.

## VPS

На этой машине можно войти командой `ssh diffract`. На сервере конфигурация
находится в `/srv/diffract-staging`. Чтобы установить или обновить её, скопируй
этот каталог и открытый ключ GitHub Actions на VPS, затем от root выполни
`bash bootstrap.sh /путь/к/открытому/ключу.pub`. Нужны Docker и Docker Compose.
Закрытый ключ хранится в секрете `STAGING_SSH_KEY` окружения GitHub `staging`.

Для просмотра журналов от root:

```bash
cd /srv/diffract-staging
STAGING_RELEASE=$(cat .release) docker compose --project-name diffract-staging \
  -f compose.yml -f compose.public.yml logs --tail=100 backend proxy
```

PostgreSQL, Redis и объекты S3 хранятся в Docker volumes между выкладками.
При провале проверки доступности скрипт запускает предыдущие образы, если
есть успешная выкладка. Миграции БД применяются при старте бэкенда и должны
быть совместимы с предыдущей версией приложения для отката образов.
