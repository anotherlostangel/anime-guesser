type InterpolationValue = string | number;

export function interpolate(
  template: string,
  params: Record<string, InterpolationValue>
): string {
  return template.replace(/\{(\w+)\}/g, (fullMatch, key: string) => {
    if (!(key in params)) return fullMatch;
    return String(params[key]);
  });
}

export const ruDictionary = {
  common: {
    home: "На главную",
    logout: "Выйти",
    guestAccount: "Гостевой аккаунт",
    registeredAccount: "Зарегистрированный аккаунт",
    copy: "Копировать",
    cancel: "Отмена",
  },
  avatar: {
    uploadButton: "Загрузить новый аватар",
    uploadLimit: "Максимум {maxKb} KB",
    customInUse: "Используется загруженный аватар",
    removeCustom: "Удалить",
    fileTooLarge: "Размер аватара превышает {maxKb} KB. Выберите файл поменьше.",
    fileTypeError: "Для аватара можно загрузить только изображение.",
    fileReadError: "Не удалось прочитать файл аватара. Попробуйте другой файл.",
  },
  app: {
    loading: "Загрузка...",
    datasetEmptyError: "Датасет пуст. Проверьте файлы в /public/data.",
    failedDatasetTitle: "Не удалось загрузить датасет",
    failedDatasetHint:
      "Проверьте /public/data/anime.json и /public/data/questions.json.",
    noQuestionsForPoolTitle: "Нет вопросов для выбранного набора",
    noQuestionsForPoolDescription: "Измените фильтры тайтлов и попробуйте снова.",
    backToSettings: "Вернуться к настройкам",
    openingBadge: "Режим: опенинг",
    openingTitle: "Угадай аниме по опенингу",
    openingDescription:
      "Режим с аудио/видео фрагментами опенингов и классическими вариантами ответа.",
    openingAction: "Перейти в режим кадров",
    tierBadge: "Раздел: тир-лист",
    tierTitle: "Тир-лист",
    tierDescription: "Конструктор тир-листов для опенингов, эндингов и изображений.",
    tierAction: "Назад к режимам",
  },
  home: {
    badge: "Anime Quiz Arena",
    title: "Выберите режим",
    frameTitle: "Угадай по кадру",
    frameDescription: "Настройте пул тайтлов и начните одиночную игру.",
    openingTitle: "Угадай по опенингу",
    openingDescription: "Соло-режим по аудио или видео фрагментам опенингов.",
    multiplayerTitle: "Мультиплеер",
    multiplayerDescription:
      "Приватное лобби с инвайт-ссылками, правами владельца и общими раундами.",
    tierListTitle: "Тир-лист Studio",
    tierListDescription:
      "Редактор тир-листов с импортом ссылок, MAL и экспортом результата.",
    tierListButton: "Тир-лист",
  },
  auth: {
    badge: "Аккаунт",
    title: "Вход",
    inviteSubtitle:
      "Вы открыли ссылку-приглашение. Войдите в аккаунт или продолжите как гость.",
    defaultSubtitle: "Войдите или создайте аккаунт по email.",
    tabGuest: "Гость",
    tabLogin: "Вход",
    tabRegister: "Регистрация",
    avatarLabel: "Выберите аватар",
    signingIn: "Выполняется вход...",
    continueAsGuest: "Продолжить как гость",
    identifierLabel: "Email или ник",
    emailLabel: "Email",
    nicknameLabel: "Никнейм",
    passwordLabel: "Пароль",
    loginButton: "Войти",
    suggestAvatarHint: "Подобрать аватар по никнейму",
    applyButton: "Применить",
    creating: "Отправка кода...",
    createAccountButton: "Получить код",
    selectAvatarAria: "Выбрать аватар {avatarId}",
    verifyTitle: "Подтверждение email",
    verifySubtitle: "Мы отправили 6-значный код на {email}.",
    codeLabel: "Код из письма",
    verifyButton: "Подтвердить",
    verifying: "Проверка...",
    resendButton: "Отправить код ещё раз",
    resending: "Отправка...",
    resendCooldown: "Можно повторить через {seconds} с",
    changeEmailButton: "Изменить email",
    codeResent: "Новый код отправлен.",
  },
  profile: {
    openMenu: "Профиль",
    title: "Профиль",
    currentAvatarLabel: "Текущий аватар",
    editAvatarLabel: "Редактирование аватара",
    saveButton: "Сохранить аватар",
    saving: "Сохранение...",
    updated: "Аватар обновлён.",
    noChanges: "Изменений нет.",
    nicknameSectionTitle: "Никнейм",
    nicknameLabel: "Новый никнейм",
    nicknameSaveButton: "Сохранить никнейм",
    nicknameUpdated: "Никнейм обновлён.",
    passwordSectionTitle: "Пароль",
    passwordSectionHint: "Чтобы сменить пароль, мы отправим код на {email}.",
    passwordStartButton: "Прислать код",
    passwordStarting: "Отправка...",
    passwordCodeLabel: "Код из письма",
    passwordNewLabel: "Новый пароль",
    passwordVerifyButton: "Сменить пароль",
    passwordVerifying: "Смена...",
    passwordUpdated: "Пароль обновлён.",
    passwordCancelButton: "Отмена",
    passwordOnlyForVerified: "Смена пароля доступна только зарегистрированным аккаунтам.",
  },
  menu: {
    badge: "Режим: кадр",
    title: "Настройки игры",
    cardsCountLabel: "Сколько карточек в игре",
    customCountAria: "Свое значение количества карточек",
    unlimited: "Без лимита",
    customValueInvalid: "Введите число больше нуля.",
    titlePoolLabel: "Набор произведений",
    selectAll: "Выбрать все",
    clearAll: "Снять все",
    searchPlaceholder: "Поиск по названию",
    searchAria: "Поиск произведений",
    titlesListAria: "Список произведений",
    nothingFound: "По этому запросу ничего не найдено.",
    quickFrameModeLabel: "Режим кадра",
    quickFrameModeToggle: "Показывать кадр на долю секунды",
    quickFrameDurationLabel: "Показ кадра (мс)",
    quickFrameDurationSuffix: "мс",
    startButton: "Начать",
    collectionCyrAL: "Кириллица А-Л",
    collectionCyrMYa: "Кириллица М-Я",
    collectionLatAM: "Латиница A-M",
    collectionLatNZ: "Латиница N-Z",
    collectionDigit: "Цифры",
    collectionOther: "Символы",
  },
  header: {
    score: "Счёт",
    answered: "Отвечено",
    accuracy: "Точность",
  },
  game: {
    timeoutAnswerTitle: "Время вышло",
    noQuestionsTitle: "Нет вопросов",
    noQuestionsHint: "Проверьте, что /public/data/questions.json заполнен.",
    resetSession: "Сбросить сессию",
    exitButton: "Выйти",
    frameAlt: "Кадр из аниме",
    frameLoading: "Загрузка кадра...",
    frameLoadError: "Не удалось загрузить кадр.",
    frameHidden: "Кадр скрыт",
    retryButton: "Повторить",
    revealOptions: "Показать варианты",
    timeoutFeedback: "Время вышло, правильный вариант подсвечен.",
    nextAria: "Следующий",
    optionAria: "Вариант {index}",
  },
  roundTimer: {
    phaseLoading: "Раунд загружается",
    phaseAnswering: "Идёт отсчёт",
    phaseResult: "Ответ зафиксирован",
    phaseError: "Кадр недоступен",
    label: "Время на ответ",
    suffixSec: "с",
  },
  results: {
    completedBadge: "Сессия завершена",
    exitBadge: "Сессия остановлена",
    title: "Итоги",
    questions: "Вопросов",
    score: "Счёт",
    currentStreak: "Текущая серия",
    maxStreak: "Макс. серия",
    correctAnswers: "Верных ответов",
    wrongAnswers: "Ошибок",
    averageTime: "Среднее время",
    accuracy: "Точность",
    recentAnswers: "Последние ответы",
    answerCorrect: "Верно",
    answerWrong: "Ошибка",
    avgSeconds: "{seconds} сек",
    emptyValue: "—",
    replayButton: "Играть снова",
  },
  placeholder: {
    comingSoon: "Скоро",
  },
  multiplayer: {
    loginFallback: "пользователь",
    badge: "Мультиплеер",
    title: "Совместная комната",
    roomActionsTitle: "Действия с комнатой",
    createRoomButton: "Создать комнату",
    joinRoomButton: "Присоединиться к комнате",
    roomCodePlaceholder: "Код комнаты",
    joinButton: "Войти",
    directInvitesLabel: "Прямые приглашения",
    roomLabel: "Комната",
    acceptButton: "Принять",
    inviteLinkLabel: "Ссылка-приглашение",
    regenerateButton: "Обновить",
    inviteCodeLabel: "Код приглашения",
    ownerLabel: "Владелец",
    unknownOwner: "неизвестно",
    roomTimersLabel: "Таймеры комнаты",
    answerTimerLabel: "Ответ (сек)",
    revealTimerLabel: "Показ ответа (сек)",
    quickFrameModeLabel: "Кадр на долю секунды",
    quickFrameDurationLabel: "Показ кадра (мс)",
    quickFrameDurationSuffix: "мс",
    roundsLabel: "Раунды",
    selectAllButton: "Выбрать все",
    deselectAllButton: "Снять все",
    startGameButton: "Начать игру",
    playersLabel: "Игроки ({count}/99)",
    inviteSearchLabel: "Приглашение через поиск",
    loginPlaceholder: "Логин",
    inviteButton: "Пригласить",
    inviteSentButton: "Отправлено",
    noMatchingUsers: "Пользователи не найдены.",
    ownerTag: "владелец",
    registered: "зарегистрирован",
    guest: "гость",
    transferOwnerButton: "Передать владение",
    kickButton: "Исключить",
    roundLabel: "Раунд {round}",
    answersLabel: "Ответов {answered}/{total}",
    pausedOwnerReconnect: "Пауза из-за переподключения владельца: {seconds}с",
    leaveRoomButton: "Покинуть комнату",
    frameAlt: "Кадр из аниме",
    frameNotFound: "Кадр не найден.",
    lobbyOwnerLabel: "Владелец лобби",
    scoreLabel: "Счёт: {score}",
    matchFinishedTitle: "Матч завершён",
    pointsShort: "очк.",
    firstCorrectCount: "Первые верные: {count}",
    firstCorrectLeaderLabel: "Больше первых правильных ответов",
    firstCorrectLeaderValue: "{leaders} — {count}",
    firstCorrectLeaderNone: "Лидер не определён",
    backToLobbyButton: "Вернуться в лобби",
    deleteRoomButton: "Удалить комнату",
    noVotes: "Нет голосов",
    inviteLinkCopied: "Ссылка-приглашение скопирована.",
    inviteLinkCopyError: "Не удалось скопировать ссылку-приглашение.",
    connectedByInvite: "Подключение по ссылке-приглашению выполнено.",
    roomCodeRequired: "Введите код комнаты.",
    joinedRoom: "Вы присоединились к комнате.",
    directInviteAccepted: "Прямое приглашение принято.",
    roomDeleted: "Комната удалена.",
    playerAddedToDirectInvites: "Игрок добавлен в список прямых приглашений.",
    playerKicked: "Игрок исключён.",
    ownershipTransferred: "Права владельца переданы.",
    gameStarted: "Игра началась.",
    roomMovedBackToLobby: "Комната возвращена в лобби.",
    backToLobbyRequested:
      "Запрос на возврат в лобби отправлен владельцу. Через 180 секунд владение перейдёт активному игроку.",
    backToLobbyRequestedBy:
      "{nickname} запросил возврат в лобби. Нажмите «Вернуться в лобби» в течение 180 секунд.",
  },
  errors: {
    requestFailed: "Ошибка запроса ({status})",
    resourceLoadFailed: "Не удалось загрузить ресурс: {url}",
    networkRequestFailed:
      "Не удалось выполнить запрос. Проверьте подключение к сети.",
    roomNotFound: "Комната не найдена.",
    historySavedAutomatically: "История сохраняется на сервере автоматически.",
  },
} as const;

export const dictionaries = {
  ru: ruDictionary,
} as const;

export type Locale = keyof typeof dictionaries;

export const activeLocale: Locale = "ru";
export const i18n = dictionaries[activeLocale];

const apiErrorTranslations: Record<string, string> = {
  "Answer already submitted.": "Ответ уже отправлен.",
  "Answers are closed for this round.": "В этом раунде ответы уже закрыты.",
  "Frame is not visible yet.": "Кадр ещё не показан.",
  "Failed to generate rounds.": "Не удалось сгенерировать раунды.",
  "Game already started.": "Игра уже началась.",
  "Game is not running.": "Игра не запущена.",
  "Game is paused while waiting for owner reconnect.":
    "Игра на паузе: ожидание переподключения владельца.",
  "Invalid answer option.": "Недопустимый вариант ответа.",
  "Invalid login or password.": "Неверный логин или пароль.",
  "Invite can be regenerated only in lobby.":
    "Ссылку-приглашение можно обновить только в лобби.",
  "Invite code conflict. Ask owner to regenerate link.":
    "Конфликт кода приглашения. Попросите владельца обновить ссылку.",
  "Invite code is invalid.": "Неверный код приглашения.",
  "Invite code is required.": "Требуется код приглашения.",
  "Invite link expired.": "Срок действия ссылки-приглашения истёк.",
  "Invites are available only in lobby.": "Приглашения доступны только в лобби.",
  "Leave your current room first.": "Сначала покиньте текущую комнату.",
  "No direct invite for this room.": "Для этой комнаты нет прямого приглашения.",
  "No questions for selected anime filters.":
    "Нет вопросов для выбранных фильтров аниме.",
  "Only owner can change room settings.":
    "Только владелец может менять настройки комнаты.",
  "Only owner can delete room.": "Только владелец может удалить комнату.",
  "Only owner can invite players.": "Только владелец может приглашать игроков.",
  "Only owner can kick players.": "Только владелец может исключать игроков.",
  "Only owner can regenerate invite.":
    "Только владелец может обновлять ссылку-приглашение.",
  "Only owner can reset room.": "Только владелец может сбросить комнату.",
  "Only owner can start game.": "Только владелец может начать игру.",
  "Only owner can transfer ownership.":
    "Только владелец может передавать владение.",
  "Only registered users can be invited by search.":
    "Через поиск можно приглашать только зарегистрированных пользователей.",
  "Owner cannot kick themselves.": "Владелец не может исключить сам себя.",
  "Player is already in room.": "Игрок уже находится в комнате.",
  "Player is not in room.": "Игрока нет в комнате.",
  "Room has no players.": "В комнате нет игроков.",
  "Room id and answer are required.":
    "Требуются идентификатор комнаты и ответ.",
  "Room id and target user id are required.":
    "Требуются идентификатор комнаты и идентификатор целевого пользователя.",
  "Room id is required.": "Требуется идентификатор комнаты.",
  "Room is full.": "Комната заполнена.",
  "Room is not finished.": "Комната ещё не завершена.",
  "Room not found.": "Комната не найдена.",
  "Round not found.": "Раунд не найден.",
  "Runtime state is missing.": "Временное состояние игры отсутствует.",
  "Settings can be changed only before game start.":
    "Настройки можно менять только до начала игры.",
  "Target player is not in room.": "Целевого игрока нет в комнате.",
  "Target user is offline.": "Целевой пользователь не в сети.",
  Unauthorized: "Требуется авторизация.",
  "User with this login already exists.":
    "Пользователь с таким логином уже существует.",
  "You are already in a room.": "Вы уже находитесь в комнате.",
  "You are not in this room.": "Вы не состоите в этой комнате.",
  "You were kicked from this lobby. Ask for a new link or direct invite.":
    "Вас исключили из этого лобби. Попросите новую ссылку или прямое приглашение.",
  "Failed to generate unique invite code.":
    "Не удалось сгенерировать уникальный код приглашения.",
  "Failed to generate unique guest login.":
    "Не удалось сгенерировать уникальный гостевой логин.",
  "Failed to fetch": i18n.errors.networkRequestFailed,
  "NetworkError when attempting to fetch resource.":
    i18n.errors.networkRequestFailed,
  "Load failed": i18n.errors.networkRequestFailed,
};

export function localizeApiError(error: string): string {
  const trimmed = error.trim();
  const translated = apiErrorTranslations[trimmed];
  if (translated) return translated;

  const normalized = trimmed.toLowerCase();
  if (
    normalized.includes("failed to fetch") ||
    normalized.includes("networkerror") ||
    normalized.includes("load failed")
  ) {
    return i18n.errors.networkRequestFailed;
  }

  return trimmed;
}
