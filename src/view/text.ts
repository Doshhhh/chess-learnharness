/** Interface strings (ru/en). "Auto" is the primary system language, like LearnHarness. */
const ru = (globalThis.navigator?.language ?? "en").toLowerCase().startsWith("ru");

/** The interface language, passed to the backend for coach texts. */
export const LANG = ru ? "ru" : "en";

export const T = {
  start: ru ? "Начальная позиция" : "Start position",
  first: ru ? "В начало" : "First",
  prev: ru ? "Назад" : "Previous",
  next: ru ? "Вперёд" : "Next",
  last: ru ? "В конец" : "Last",
  play: ru ? "Проиграть" : "Play",
  pause: ru ? "Пауза" : "Pause",
  undo: ru ? "Отменить ход" : "Undo",
  reset: ru ? "Сначала" : "Reset",
  yourMove: (white: boolean) => (ru ? `Ваш ход: ${white ? "белые" : "чёрные"}` : `Your move: ${white ? "White" : "Black"}`),
  opponent: ru ? "Ход соперника…" : "Opponent is moving…",
  done: ru ? "Готово — можно отправлять" : "Done — you can submit",
  offLine: ru ? "Ход сделан — можно отправить или отменить" : "Move made — submit it or undo",
  correct: ru ? "Верно" : "Correct",
  wrong: ru ? "Не то" : "Not quite",
  expected: (line: string) => (ru ? `Решение: ${line}` : `Solution: ${line}`),
  played: (line: string) => (ru ? `Ваши ходы: ${line}` : `Your moves: ${line}`),
  unavailable: ru ? "Доску не удалось показать" : "The board could not be shown",
  loading: ru ? "Расставляю фигуры…" : "Setting up the board…",
  playView: ru ? "Шахматы" : "Chess",
  playTitle: ru ? "Партия против Stockfish" : "A game against Stockfish",
  white: ru ? "Белые" : "White",
  black: ru ? "Чёрные" : "Black",
  random: ru ? "Случайно" : "Random",
  opponentRating: ru ? "Рейтинг соперника" : "Opponent rating",
  playButton: ru ? "Играть" : "Play",
  backToGame: ru ? "Вернуться к партии" : "Back to the game",
  youPlay: (white: boolean) => (ru ? `Вы играете ${white ? "белыми" : "чёрными"}` : `You play ${white ? "White" : "Black"}`),
  hint: ru ? "Подсказка" : "Hint",
  takeback: ru ? "Взять ход назад" : "Take back",
  resign: ru ? "Сдаться" : "Resign",
  newGame: ru ? "Новая партия" : "New game",
  win: ru ? "Вы выиграли" : "You won",
  loss: ru ? "Вы проиграли" : "You lost",
  drawn: ru ? "Ничья" : "Draw",
  reason: (reason: string) =>
    (ru ? { checkmate: "мат", stalemate: "пат", draw: "ничья по правилам", resign: "сдача" } : { checkmate: "checkmate", stalemate: "stalemate", draw: "draw by rule", resign: "resignation" })[reason] ?? reason,
  reviewButton: ru ? "Разобрать партию" : "Review the game",
  analysing: ru ? "Разбираю партию…" : "Reviewing the game…",
  accuracy: (you: string, bot: string) => (ru ? `Точность: вы ${you}, соперник ${bot}` : `Accuracy: you ${you}, opponent ${bot}`),
  assists: (hints: number, takebacks: number) => (ru ? `Подсказок: ${hints}, ходов назад: ${takebacks}` : `Hints: ${hints}, take-backs: ${takebacks}`),
  keyMoments: ru ? "Ключевые моменты" : "Key moments",
  suggest: (elo: number) => (ru ? `Следующая партия: рейтинг ${elo}` : `Next game: rating ${elo}`),
  commentPending: ru ? "Тренер пишет…" : "The coach is writing…",
  commentFailed: ru ? "Не удалось получить комментарий" : "Could not get a comment",
  retry: ru ? "Повторить" : "Retry",
  noModel: ru ? "Нет модели для комментариев: выберите её в настройках плагина" : "No model for comments: pick one in the plugin settings",
  openSettings: ru ? "Открыть настройки" : "Open settings",
  commentModel: ru ? "Модель для комментариев тренера" : "Model for coach comments",
  commentModelHint: ru ? "Если не выбрана, берётся дешёвая модель из настроек LearnHarness." : "When none is picked, the cheap model from the LearnHarness settings is used.",
  cls: (cls: string) =>
    (ru ? { best: "лучший ход", good: "хороший ход", inaccuracy: "неточность", mistake: "ошибка", blunder: "зевок" } : { best: "best move", good: "good move", inaccuracy: "inaccuracy", mistake: "mistake", blunder: "blunder" })[cls] ?? cls,
};

/** "1. e4 e5 2. Nf3" numbering for a line starting from a FEN. */
export function numbered(sans: readonly string[], fen: string): { label: string; ply: number }[] {
  const fields = fen.split(" ");
  let moveNumber = Number(fields[5] ?? "1") || 1;
  let white = (fields[1] ?? "w") === "w";
  return sans.map((san, index) => {
    const label = white ? `${moveNumber}. ${san}` : index === 0 ? `${moveNumber}… ${san}` : san;
    if (!white) moveNumber += 1;
    white = !white;
    return { label, ply: index + 1 };
  });
}
