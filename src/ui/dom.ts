/** 小さな DOM 生成ヘルパ */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: { className?: string; text?: string; title?: string; onClick?: () => void; disabled?: boolean } = {},
  children: readonly (Node | string | null)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props.className !== undefined) node.className = props.className;
  if (props.text !== undefined) node.textContent = props.text;
  if (props.title !== undefined) node.title = props.title;
  if (props.onClick !== undefined) node.addEventListener('click', props.onClick);
  if (props.disabled === true && node instanceof HTMLButtonElement) node.disabled = true;
  for (const c of children) {
    if (c === null) continue;
    node.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

export function requireElement<T extends HTMLElement>(id: string, ctor: new () => T): T {
  const node = document.getElementById(id);
  if (!(node instanceof ctor)) throw new Error(`要素 #${id} が見つからないか、型が違います`);
  return node;
}

/** シナリオ開始時刻からの経過分を時計表示に */
export function clockText(startHour: number, minute: number): string {
  const total = startHour * 60 + minute;
  const h = Math.floor(total / 60) % 24;
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function elapsedText(minute: number): string {
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  return h > 0 ? `${h}時間${m}分` : `${m}分`;
}
