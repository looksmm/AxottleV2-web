# AxottleV2 Web

Веб-интерфейс [AxottleV2](https://github.com/looksmm/AxottleV2) на Next.js и React. Из этого же модуля Go получает ресурсы форм, редактора, кнопок и оформления страниц. Обе части панели используют одну закреплённую версию.

## Сборка и проверка

Используйте версию Go из [go.mod](go.mod), Node.js из [.nvmrc](.nvmrc) и npm.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run build
go test ./...
```

Для разработки используйте `npm run dev`. Запросы к `/api/v1` отправляются на локальный порт 8080. Задать другой адрес можно через `AXOTTLE_DEV_API_URL`. Для встраивания панели запускайте `python3 scripts/open-core/build-ui.py` из основного проекта.

## Происхождение

Модуль выделен из [AxottleV2](https://github.com/looksmm/AxottleV2/tree/b2ef237f32927aed9dd56c83cb9b732658d4459d), открытого форка [Axottle/axottle](https://github.com/Axottle/axottle) на базе [looksmm/axottle](https://github.com/looksmm/axottle). Сохранены [авторство и лицензия MIT](LICENSE).
