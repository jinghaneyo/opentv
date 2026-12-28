import type { NodePath, PluginObj, types as BabelTypes } from '@babel/core';

type T = typeof BabelTypes;
type Region = 'show' | 'skip' | undefined;

const CJK = /[\u3400-\u9fff]/;
const RUNTIME = '@/i18n/ko-text';
// 화면에 보이지 않는 값(식별자, 검색어)을 담는 이름.
const HIDDEN_KEY = /^(id|key|type|kind|mode|className|style|href|src|to|rel|role|target|htmlFor|value|icon|model|keywords?|testId|pattern|regex|data-.*)$/;
// 고른 문구를 서버에 그대로 보내는 표. 화면에 보일 때만 koText로 번역한다.
const SENT_TABLE = /^FEEDBACK_TAGS$/;
const SHOWN_ATTRIBUTE = /^(title|placeholder|alt|label|aria-label|aria-description|description|hint|text)$/;
const MATCHING_CALL = /^(includes|startsWith|endsWith|indexOf|split|match|test|get|has|set|getItem|setItem|querySelector|getElementById|addEventListener|flyCursorTo|t|warn|error|log|info|debug)$/;

/** React와 같은 규칙으로 JSX 문장의 줄바꿈과 들여쓰기를 정리한다. */
export function jsxText(raw: string): string {
  const lines = raw.split(/\r\n|\n|\r/);
  return lines
    .map((line, i) => {
      let text = line.replace(/\t/g, ' ');
      if (i > 0) text = text.replace(/^ +/, '');
      if (i < lines.length - 1) text = text.replace(/ +$/, '');
      return text;
    })
    .filter(Boolean)
    .join(' ');
}

const nameOf = (node: any): string => node?.name?.name ?? node?.name ?? node?.value ?? '';

/** 조건식이 "중국어인가"를 묻는지 판정한다. true면 참일 때 중국어, false면 거짓일 때 중국어다. */
function asksChinese(node: any): boolean | undefined {
  switch (node?.type) {
    case 'Identifier': return /^(isZh|zh|chinese)$/.test(node.name) ? true : undefined;
    case 'MemberExpression':
    case 'OptionalMemberExpression': return node.computed ? undefined : asksChinese(node.property);
    case 'CallExpression': return asksChinese(node.callee);
    case 'TSNonNullExpression': return asksChinese(node.expression);
    case 'UnaryExpression': {
      const inner = node.operator === '!' ? asksChinese(node.argument) : undefined;
      return inner === undefined ? undefined : !inner;
    }
    case 'LogicalExpression': return asksChinese(node.left) ?? asksChinese(node.right);
    case 'BinaryExpression': {
      const side = [node.left, node.right].find(n => n.type === 'StringLiteral');
      if (!side || !/^(zh|zh-CN|en|en-US)$/.test(side.value) || !/^[!=]==?$/.test(node.operator)) return undefined;
      return side.value.startsWith('zh') === node.operator.startsWith('=');
    }
    default: return undefined;
  }
}

const leaves = (node: any): boolean => {
  const last = node?.type === 'BlockStatement' ? node.body.at(-1) : node;
  return last?.type === 'ReturnStatement' || last?.type === 'ThrowStatement';
};

function objectRegion(property: any, object: any, file: string): Region {
  const key = nameOf(property.key);
  if (HIDDEN_KEY.test(key) && !file.includes('/i18n/')) return 'skip';
  const keys = new Set(object.properties.map((p: any) => nameOf(p.key)));
  if (/^(zh|ja|ko)([-_]?[A-Z]{2})?$|(Zh|Ja|Ko)$/.test(key)) return 'skip';
  if (keys.has(key + 'En') || keys.has(key + 'Zh')) return keys.has(key + 'En') ? 'skip' : 'show';
  if (/^en([-_]?US)?$/.test(key)) return keys.has('ko') || keys.has('ko-KR') ? 'skip' : 'show';
  if (key.endsWith('En')) return keys.has(key.replace(/En$/, 'Ko')) ? 'skip' : 'show';
  return undefined;
}

/** 글자에서 바깥으로 올라가며 이 문장이 한국어 화면에 그대로 나오는 자리인지 찾는다. */
function shown(path: NodePath<any>, text: string, file: string): boolean {
  if (path.findParent(p => p.isVariableDeclarator() && SENT_TABLE.test(nameOf(p.node.id)))) return false;
  const chinese = CJK.test(text);
  const english = () => !chinese;
  for (let at: NodePath<any> = path; at.parentPath; at = at.parentPath) {
    const parent = at.parentPath.node;
    const slot = at.key;
    if (parent.type.startsWith('TS') && !/^TS(As|NonNull|Satisfies)/.test(parent.type)) return false;
    switch (parent.type) {
      case 'ImportDeclaration': case 'ExportAllDeclaration': case 'ExportNamedDeclaration':
        if (at === path) return false;
        break;
      case 'ImportExpression': case 'TaggedTemplateExpression': case 'SwitchCase':
        if (at === path || slot === 'test') return false;
        break;
      case 'BinaryExpression':
        if (parent.operator !== '+') return false;
        break;
      case 'MemberExpression': case 'OptionalMemberExpression':
        if (slot === 'property') return false;
        break;
      case 'CallExpression': case 'OptionalCallExpression': case 'NewExpression':
        if (at.listKey === 'arguments' && (parent.callee.type === 'Import' ||
            MATCHING_CALL.test(nameOf((parent.callee as any).property ?? parent.callee)) || nameOf(parent.callee) === 'RegExp')) return false;
        break;
      case 'JSXAttribute': {
        const name = nameOf(parent);
        if (HIDDEN_KEY.test(name)) return false;
        if (at === path && !chinese && SHOWN_ATTRIBUTE.test(name) && file.includes('/web/src/')) return true;
        break;
      }
      case 'ConditionalExpression': case 'IfStatement': {
        if (slot === 'test') return false;
        const zh = asksChinese(parent.test);
        if (zh !== undefined) return zh === (slot === 'consequent') ? false : english();
        break;
      }
      case 'LogicalExpression':
        if (slot === 'right' && parent.operator === '&&') {
          const zh = asksChinese(parent.left);
          if (zh !== undefined) return zh ? false : english();
        }
        break;
      case 'BlockStatement':
        for (const before of parent.body.slice(0, slot as number)) {
          if (before.type === 'IfStatement' && !before.alternate && asksChinese(before.test) === true && leaves(before.consequent)) return english();
        }
        break;
      case 'ObjectProperty': {
        if (slot === 'key') return false;
        const region = objectRegion(parent, at.parentPath.parent, file);
        if (region) return region === 'show' && english();
        break;
      }
      case 'VariableDeclarator':
        if (/(En|_EN)$/.test(nameOf(parent.id))) return english();
        if (file.includes('/i18n/')) {
          const name = nameOf(parent.id);
          if (/^(zh|ja|ko)([A-Z_]|$)|(Zh|Ja|Ko)$/.test(name)) return false;
          if (/^en([A-Z]|$)/.test(name)) return english();
        }
        break;
      case 'AssignmentPattern':
        if (slot === 'right' && !chinese) return false;
        break;
    }
  }
  if (!/\/web\/src\/(?!i18n\/|data\/|tracking\/|seo\/)/.test(file)) return false;
  // 언어 구분 없이 적힌 문장: 중국어 전용 화면과 JSX에 직접 쓴 영어.
  return chinese || path.isJSXText();
}

/** 한국어 화면에 나올 문장을 번역표 조회(koText)로 감싼다. 원본 소스는 바뀌지 않는다. */
export function koPlugin({ types: t }: { types: T }, options: { collect?: (text: string, file: string, line: number) => void } = {}): PluginObj {
  return {
    name: 'opentv-ko',
    visitor: {
      Program: {
        exit(program, state) {
          const file = (state.filename ?? '').replaceAll('\\', '/');
          if (!/\/(web\/src|shared)\//.test(file) || /\/i18n\/(ko-text|locale|zh)\.ts$/.test(file)) return;
          let used = false;
          const name = program.scope.generateUidIdentifier('koText');
          const wrap = (path: NodePath<any>, text: string, args: any[] = []) => {
            used = true;
            options.collect?.(text, file, path.node.loc?.start.line ?? 0);
            return t.callExpression(t.cloneNode(name), [t.stringLiteral(text), ...args]);
          };
          const translatable = (path: NodePath<any>, text: string) =>
            (CJK.test(text) || /[A-Za-z]{2}/.test(text)) && shown(path, text, file);
          program.traverse({
            StringLiteral(path) {
              if (!translatable(path, path.node.value)) return;
              const call = wrap(path, path.node.value);
              path.replaceWith(path.parentPath.isJSXAttribute() ? t.jsxExpressionContainer(call) : call);
              path.skip();
            },
            TemplateLiteral: {
              exit(path) {
                const text = path.node.quasis.map((q, i) => (i ? `{${i - 1}}` : '') + (q.value.cooked ?? '')).join('');
                if (!translatable(path, text.replace(/\{\d+\}/g, ''))) return;
                path.replaceWith(wrap(path, text, path.node.expressions));
                path.skip();
              },
            },
            JSXText(path) {
              const text = jsxText(path.node.value);
              const core = text.trim();
              if (!translatable(path, core)) return;
              const [before, after] = text.split(core) as [string, string];
              const call = jsxPadding(t, before, wrap(path, core), after);
              path.replaceWith(t.jsxExpressionContainer(call));
              path.skip();
            },
          });
          if (used) {
            program.unshiftContainer('body', t.importDeclaration(
              [t.importSpecifier(t.cloneNode(name), t.identifier('koText'))], t.stringLiteral(RUNTIME)));
          }
        },
      },
    },
  };
}

function jsxPadding(t: T, before: string, call: any, after: string) {
  let out = call;
  if (before) out = t.binaryExpression('+', t.stringLiteral(before), out);
  if (after) out = t.binaryExpression('+', out, t.stringLiteral(after));
  return out;
}
