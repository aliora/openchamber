// The notification text OpenChamber writes itself, in the interface language.
//
// The server cannot reach `packages/ui`, so the defaults the settings page
// shows as placeholders (`settings.notifications.page.template.defaults.*`)
// are mirrored here. A missing or unknown tag falls back to English, which is
// what every build did before this list existed.

const en = {
  readyTitle: '{agent_name} is ready',
  readyMessage: '{model_name} completed the task',
  errorTitle: 'Tool error',
  errorBody: 'An error occurred',
  questionTitle: 'Input needed',
  questionBody: 'Agent is waiting for your response',
  permissionTitle: 'Permission required',
  permissionBody: 'Agent is waiting for your approval',
  planModeTitle: 'Switch to plan mode',
  buildModeTitle: 'Switch to build mode',
  limitResetTitle: 'Claude limit reset available',
  limitResetBody: '{account}: a limit reset is waiting for you in Usage.',
  limitResetBodyUntil: '{account}: a limit reset is waiting for you in Usage. Use it by {date}.',
};

const de = {
  readyTitle: '{agent_name} ist bereit',
  readyMessage: '{model_name} hat die Aufgabe abgeschlossen',
  errorTitle: 'Werkzeugfehler',
  errorBody: 'Ein Fehler ist aufgetreten',
  questionTitle: 'Eingabe erforderlich',
  questionBody: 'Der Agent wartet auf deine Antwort',
  permissionTitle: 'Berechtigung erforderlich',
  permissionBody: 'Der Agent wartet auf deine Freigabe',
  planModeTitle: 'Zum Planmodus wechseln',
  buildModeTitle: 'Zum Build-Modus wechseln',
  limitResetTitle: 'Claude-Limit kann zurückgesetzt werden',
  limitResetBody: '{account}: Unter Nutzung wartet ein Zurücksetzen der Limits auf dich.',
  limitResetBodyUntil: '{account}: Unter Nutzung wartet ein Zurücksetzen der Limits auf dich. Nutze es bis {date}.',
};

const fr = {
  readyTitle: '{agent_name} est prêt',
  readyMessage: '{model_name} a terminé la tâche',
  errorTitle: "Erreur d'outil",
  errorBody: 'Une erreur est survenue',
  questionTitle: 'Entrée nécessaire',
  questionBody: "L'agent attend votre réponse",
  permissionTitle: 'Autorisation requise',
  permissionBody: "L'agent attend votre autorisation",
  planModeTitle: 'Passer en mode plan',
  buildModeTitle: 'Passer en mode build',
  limitResetTitle: 'Réinitialisation des limites Claude disponible',
  limitResetBody: '{account} : une réinitialisation des limites vous attend dans Utilisation.',
  limitResetBodyUntil: '{account} : une réinitialisation des limites vous attend dans Utilisation. À utiliser avant le {date}.',
};

const nl = {
  readyTitle: '{agent_name} is gereed',
  readyMessage: '{model_name} heeft de taak voltooid',
  errorTitle: 'Toolfout',
  errorBody: 'Er is een fout opgetreden',
  questionTitle: 'Invoer nodig',
  questionBody: 'De agent wacht op je antwoord',
  permissionTitle: 'Toestemming vereist',
  permissionBody: 'De agent wacht op je goedkeuring',
  planModeTitle: 'Naar planmodus schakelen',
  buildModeTitle: 'Naar buildmodus schakelen',
  limitResetTitle: 'Claude-limiet kan worden gereset',
  limitResetBody: '{account}: er staat een limietreset voor je klaar bij Gebruik.',
  limitResetBodyUntil: '{account}: er staat een limietreset voor je klaar bij Gebruik. Gebruik hem vóór {date}.',
};

const zhCN = {
  readyTitle: '{agent_name} 已完成',
  readyMessage: '{model_name} 已完成任务',
  errorTitle: '工具错误',
  errorBody: '发生错误',
  questionTitle: '需要输入',
  questionBody: '智能体正在等待你的回复',
  permissionTitle: '需要权限',
  permissionBody: '智能体正在等待你的批准',
  planModeTitle: '切换到 Plan 模式',
  buildModeTitle: '切换到 Build 模式',
  limitResetTitle: 'Claude 限额可重置',
  limitResetBody: '{account}：用量中有一次限额重置可用。',
  limitResetBodyUntil: '{account}：用量中有一次限额重置可用，请在 {date} 前使用。',
};

const zhTW = {
  readyTitle: '{agent_name} 已完成',
  readyMessage: '{model_name} 已完成任務',
  errorTitle: '工具錯誤',
  errorBody: '發生錯誤',
  questionTitle: '需要輸入',
  questionBody: '智慧體正在等待你的回覆',
  permissionTitle: '需要權限',
  permissionBody: '智慧體正在等待你的核准',
  planModeTitle: '切換到 Plan 模式',
  buildModeTitle: '切換到 Build 模式',
  limitResetTitle: 'Claude 限額可重設',
  limitResetBody: '{account}：用量中有一次限額重設可用。',
  limitResetBodyUntil: '{account}：用量中有一次限額重設可用，請在 {date} 前使用。',
};

const uk = {
  readyTitle: '{agent_name} готовий',
  readyMessage: '{model_name} виконав завдання',
  errorTitle: 'Помилка інструменту',
  errorBody: 'Сталася помилка',
  questionTitle: 'Потрібна відповідь',
  questionBody: 'Агент чекає на вашу відповідь',
  permissionTitle: 'Потрібен дозвіл',
  permissionBody: 'Агент чекає на ваше схвалення',
  planModeTitle: 'Перейти в режим планування',
  buildModeTitle: 'Перейти в режим збирання',
  limitResetTitle: 'Доступне скидання ліміту Claude',
  limitResetBody: '{account}: у розділі використання на вас чекає одне скидання ліміту.',
  limitResetBodyUntil: '{account}: у розділі використання на вас чекає одне скидання ліміту. Скористайтеся ним до {date}.',
};

const es = {
  readyTitle: '{agent_name} está listo',
  readyMessage: '{model_name} completó la tarea',
  errorTitle: 'Error de herramienta',
  errorBody: 'Se produjo un error',
  questionTitle: 'Entrada necesaria',
  questionBody: 'El agente espera tu respuesta',
  permissionTitle: 'Permiso necesario',
  permissionBody: 'El agente espera tu aprobación',
  planModeTitle: 'Cambiar al modo plan',
  buildModeTitle: 'Cambiar al modo build',
  limitResetTitle: 'Restablecimiento del límite de Claude disponible',
  limitResetBody: '{account}: tienes un restablecimiento del límite en Uso.',
  limitResetBodyUntil: '{account}: tienes un restablecimiento del límite en Uso. Úsalo antes del {date}.',
};

const ptBR = {
  readyTitle: '{agent_name} está pronto',
  readyMessage: '{model_name} concluiu a tarefa',
  errorTitle: 'Erro de ferramenta',
  errorBody: 'Ocorreu um erro',
  questionTitle: 'Entrada necessária',
  questionBody: 'O agente está aguardando sua resposta',
  permissionTitle: 'Permissão necessária',
  permissionBody: 'O agente está aguardando sua aprovação',
  planModeTitle: 'Mudar para o modo plano',
  buildModeTitle: 'Mudar para o modo build',
  limitResetTitle: 'Redefinição do limite do Claude disponível',
  limitResetBody: '{account}: há uma redefinição de limite à sua espera em Uso.',
  limitResetBodyUntil: '{account}: há uma redefinição de limite à sua espera em Uso. Use até {date}.',
};

const ko = {
  readyTitle: '{agent_name} 준비 완료',
  readyMessage: '{model_name}이(가) 작업을 완료했습니다',
  errorTitle: '도구 오류',
  errorBody: '오류가 발생했습니다',
  questionTitle: '입력이 필요합니다',
  questionBody: '에이전트가 답변을 기다리고 있습니다',
  permissionTitle: '권한 필요',
  permissionBody: '에이전트가 승인을 기다리고 있습니다',
  planModeTitle: 'Plan 모드로 전환',
  buildModeTitle: 'Build 모드로 전환',
  limitResetTitle: 'Claude 한도 초기화 가능',
  limitResetBody: '{account}: 사용량에서 한도 초기화를 한 번 쓸 수 있습니다.',
  limitResetBodyUntil: '{account}: 사용량에서 한도 초기화를 한 번 쓸 수 있습니다. {date}까지 사용하세요.',
};

const pl = {
  readyTitle: '{agent_name} jest gotowy',
  readyMessage: '{model_name} zakończył zadanie',
  errorTitle: 'Błąd narzędzia',
  errorBody: 'Wystąpił błąd',
  questionTitle: 'Wymagane dane wejściowe',
  questionBody: 'Agent czeka na Twoją odpowiedź',
  permissionTitle: 'Wymagane uprawnienie',
  permissionBody: 'Agent czeka na Twoją zgodę',
  planModeTitle: 'Przełącz na tryb planowania',
  buildModeTitle: 'Przełącz na tryb budowania',
  limitResetTitle: 'Dostępny reset limitu Claude',
  limitResetBody: '{account}: w sekcji Zużycie czeka jeden reset limitu.',
  limitResetBodyUntil: '{account}: w sekcji Zużycie czeka jeden reset limitu. Wykorzystaj go do {date}.',
};

const ja = {
  readyTitle: '{agent_name} の準備ができました',
  readyMessage: '{model_name} がタスクを完了しました',
  errorTitle: 'ツールエラー',
  errorBody: 'エラーが発生しました',
  questionTitle: '入力が必要です',
  questionBody: 'エージェントが回答を待っています',
  permissionTitle: '権限が必要です',
  permissionBody: 'エージェントが承認を待っています',
  planModeTitle: 'Plan モードに切り替え',
  buildModeTitle: 'Build モードに切り替え',
  limitResetTitle: 'Claude の上限をリセットできます',
  limitResetBody: '{account}: 使用量で上限リセットを 1 回使えます。',
  limitResetBodyUntil: '{account}: 使用量で上限リセットを 1 回使えます。期限は {date} です。',
};

const tr = {
  readyTitle: '{agent_name} hazır',
  readyMessage: '{model_name} görevi tamamladı',
  errorTitle: 'Araç hatası',
  errorBody: 'Bir hata oluştu',
  questionTitle: 'Girdi gerekiyor',
  questionBody: 'Ajan yanıtınızı bekliyor',
  permissionTitle: 'İzin gerekiyor',
  permissionBody: 'Ajan onayınızı bekliyor',
  planModeTitle: 'Plan moduna geç',
  buildModeTitle: 'Build moduna geç',
  limitResetTitle: 'Claude limit sıfırlama hakkı geldi',
  limitResetBody: '{account}: Kullanım bölümünde bir limit sıfırlama hakkın var.',
  limitResetBodyUntil: '{account}: Kullanım bölümünde bir limit sıfırlama hakkın var. Son kullanma: {date}.',
};

const ar = {
  readyTitle: '{agent_name} جاهز',
  readyMessage: 'أكمل {model_name} المهمة',
  errorTitle: 'خطأ في أداة',
  errorBody: 'حدث خطأ',
  questionTitle: 'مطلوب إدخال',
  questionBody: 'الوكيل بانتظار ردك',
  permissionTitle: 'مطلوب إذن',
  permissionBody: 'الوكيل بانتظار موافقتك',
  planModeTitle: 'التبديل إلى وضع التخطيط',
  buildModeTitle: 'التبديل إلى وضع البناء',
  limitResetTitle: 'إعادة تعيين حد Claude متاحة',
  limitResetBody: '{account}: لديك إعادة تعيين واحدة للحد في الاستخدام.',
  limitResetBodyUntil: '{account}: لديك إعادة تعيين واحدة للحد في الاستخدام. استخدمها قبل {date}.',
};

const he = {
  readyTitle: '{agent_name} מוכן',
  readyMessage: '{model_name} השלים את המשימה',
  errorTitle: 'שגיאת כלי',
  errorBody: 'אירעה שגיאה',
  questionTitle: 'נדרש קלט',
  questionBody: 'הסוכן ממתין לתשובתך',
  permissionTitle: 'נדרשת הרשאה',
  permissionBody: 'הסוכן ממתין לאישורך',
  planModeTitle: 'מעבר למצב תכנון',
  buildModeTitle: 'מעבר למצב בנייה',
  limitResetTitle: 'איפוס מגבלת Claude זמין',
  limitResetBody: '{account}: איפוס מגבלה אחד מחכה לך בשימוש.',
  limitResetBodyUntil: '{account}: איפוס מגבלה אחד מחכה לך בשימוש. יש לנצל אותו עד {date}.',
};

export const NOTIFICATION_TEXT_BY_LOCALE = {
  en,
  de,
  fr,
  nl,
  'zh-CN': zhCN,
  'zh-TW': zhTW,
  uk,
  es,
  'pt-BR': ptBR,
  ko,
  pl,
  ja,
  tr,
  ar,
  he,
};

const DEFAULT_NOTIFICATION_LOCALE = 'en';

/**
 * Coerce a caller-supplied tag to one we have text for.
 *
 * Unknown, absent and malformed all collapse to English: the language is a
 * preference about wording, and a notification in English is a better answer
 * than one with no text at all.
 */
export function normalizeNotificationLocale(value) {
  const requested = value?.trim?.();
  if (!requested) return DEFAULT_NOTIFICATION_LOCALE;
  if (Object.hasOwn(NOTIFICATION_TEXT_BY_LOCALE, requested)) return requested;

  const normalized = requested.toLowerCase().replace(/_/g, '-');
  const tags = Object.keys(NOTIFICATION_TEXT_BY_LOCALE);
  const exact = tags.find((tag) => tag.toLowerCase() === normalized);
  if (exact) return exact;
  const regional = tags.find((tag) => normalized.startsWith(`${tag.toLowerCase()}-`));
  if (regional) return regional;
  const base = normalized.split('-')[0];
  return tags.find((tag) => tag.toLowerCase() === base) ?? DEFAULT_NOTIFICATION_LOCALE;
}

/** The text OpenChamber writes when the user left a template field empty. */
export function notificationTexts(locale) {
  return NOTIFICATION_TEXT_BY_LOCALE[normalizeNotificationLocale(locale)];
}

/**
 * The default template set for a language. The error and question bodies stay
 * `{last_message}`: those notifications exist to show what the agent said.
 */
export function defaultNotificationTemplates(locale) {
  const texts = notificationTexts(locale);
  return {
    completion: { title: texts.readyTitle, message: texts.readyMessage },
    error: { title: texts.errorTitle, message: '{last_message}' },
    question: { title: texts.questionTitle, message: '{last_message}' },
    subtask: { title: texts.readyTitle, message: texts.readyMessage },
  };
}

/**
 * Render one of these texts. It is kept here, not taken from the template
 * runtime, because a default has to render even when template resolution is
 * the thing that failed.
 */
export function renderNotificationText(template, variables) {
  return template.replace(/\{(\w+)\}/g, (_match, key) => {
    const value = variables[key];
    if (value === undefined || value === null) return '';
    return String(value);
  });
}

/**
 * A stored template entry with its empty fields replaced by the language's
 * default. An empty field is how the settings page shows "no custom text"
 * (it renders the default as the placeholder), so empty means default here
 * too — one field can be custom while the other still follows the language.
 */
export function withTemplateDefaults(entry, defaults) {
  const pick = (candidate, fallback) => (candidate?.trim?.() ? candidate : fallback);
  return {
    title: pick(entry?.title, defaults.title),
    message: pick(entry?.message, defaults.message),
  };
}
