// 한국어 화면용 번역표 조회. web/ko-plugin.ts가 빌드할 때 화면 문장을 koText(...)로 감싼다.
// 앱의 다른 모듈도 이 파일을 불러오므로, 여기서는 앱 모듈을 import하지 않는다(순환 방지).
const FLAG = 'opentv.koText';

function readFlag(): boolean {
  try {
    return typeof document !== 'undefined' && localStorage.getItem(FLAG) === '1';
  } catch {
    // fail-open: 저장소를 못 읽으면 원문으로 표시한다.
    return false;
  }
}

/** 이 페이지가 한국어 번역표를 켠 상태로 시작했는지 여부. */
export const koActive = readFlag();

// 모듈 맨 위에 적힌 상수 문장도 번역되도록, 다른 모듈이 실행되기 전에 표를 다 읽는다.
// 표를 못 읽어도 앱은 원문으로 열려야 한다.
const table: Record<string, string> = koActive
  ? await import('./ko-text.json').then(m => m.default, () => ({}))
  : {};

export function koText(text: string, ...args: unknown[]): string {
  const translated = table[text] ?? text;
  return args.length ? translated.replace(/\{(\d+)\}/g, (_, i) => String(args[i])) : translated;
}

/** 서버가 보낸 목록(스킬·도구·템플릿)의 문장을 한국어로 바꾼다. 한 단어 영어는 식별자일 수 있어 건드리지 않는다. */
export function koData<Value>(value: Value): Value {
  if (!koActive) return value;
  if (typeof value === 'string') return (/[\s\u3400-\u9fff]/.test(value) ? table[value] ?? value : value) as Value;
  if (Array.isArray(value)) return value.map(koData) as Value;
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, any> = Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, /^(nodes|edges|i18n)$/.test(key) ? item : koData(item)]));
  // 원격 템플릿은 언어별 이름과 설명을 함께 보내므로 그 한국어를 쓴다.
  const ko = out.i18n?.ko ?? out.i18n?.['ko-KR'];
  return (ko ? { ...out, ...ko, i18n: { ...out.i18n, 'en-US': ko } } : out) as Value;
}

/** 다음에 열 때 쓸 상태를 저장한다. 저장하지 못하면 false(새로고침이 되풀이되지 않게 한다). */
export function rememberKorean(on: boolean): boolean {
  try {
    if (on) localStorage.setItem(FLAG, '1');
    else localStorage.removeItem(FLAG);
  } catch {
    // fail-open: 저장하지 못하면 아래 비교에서 false가 된다.
  }
  return readFlag() === on;
}
