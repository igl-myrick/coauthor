import type { ChainedCommands, Editor } from '@tiptap/react';
import {
  Bold,
  ChevronDown,
  Ellipsis,
  Italic,
  Link,
  List,
  ListOrdered,
  MessageSquarePlus,
  Underline,
  type LucideIcon,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useLayout } from '../shell/layout';
import { Menu } from '../shell/Menu';
import { ColorPicker } from './ColorPicker';
import { LinkPopover } from './LinkPopover';
import { useToolbarState, type BlockStyle } from './toolbar-state';
import { useKeyboardInset } from './use-keyboard-inset';
import './Toolbar.css';

const STYLES: { block: Exclude<BlockStyle, 'other'>; label: string }[] = [
  { block: 'paragraph', label: 'Normal text' },
  { block: 'heading1', label: 'Heading 1' },
  { block: 'heading2', label: 'Heading 2' },
  { block: 'heading3', label: 'Heading 3' },
];

const shortcut = (keys: string) => `Control+${keys} Meta+${keys}`;

// The controls in roving-focus order (design system §4.4).
const CONTROLS = [
  'style',
  'bold',
  'italic',
  'underline',
  'textColor',
  'highlight',
  'bulletList',
  'orderedList',
  'link',
  'comment',
  'more',
] as const;
type Control = (typeof CONTROLS)[number];

/**
 * The formatting toolbar above the page (formatting toolbar design): every format of the
 * content schema, both color pickers and the link field, and Comment for those who may comment
 * (comments design, 4.10c). Commenters see a toolbar with only Comment; the document screen
 * decides. A `role="toolbar"` with roving focus: arrows move along it, Tab leaves it. On phones
 * it is fixed above the on-screen keyboard, shown only while editing, or always with only Comment.
 */
export function Toolbar({
  editor,
  comment = null,
  commentOnly = false,
}: {
  editor: Editor;
  /** Comment's action, and whether a content error rules it out; null hides it. */
  comment?: { onComment: () => void; blocked: boolean } | null;
  /** Only Comment, for people who may comment but not edit. */
  commentOnly?: boolean;
}) {
  const state = useToolbarState(editor);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const controls: readonly Control[] = commentOnly
    ? ['comment']
    : CONTROLS.filter((name) => name !== 'comment' || comment !== null);
  const [focused, setFocused] = useState<Control>(commentOnly ? 'comment' : 'style');
  const [linkOpen, setLinkOpen] = useState(false);
  const linkRef = useRef<HTMLButtonElement | null>(null);
  const phone = useLayout() === 'phone';
  const keyboardInset = useKeyboardInset();
  const [editing, setEditing] = useState(() => editor.isFocused);

  // On phones the bar shows while the editor, the bar or one of its menus or panels has
  // focus. Tapping a button blurs the editor before focus lands in the bar, so a blur is
  // judged a frame later, once focus has settled.
  const settleRef = useRef<number | null>(null);
  const settle = useCallback(() => {
    if (settleRef.current !== null) cancelAnimationFrame(settleRef.current);
    settleRef.current = requestAnimationFrame(() => {
      settleRef.current = null;
      const bar = toolbarRef.current;
      const active = document.activeElement;
      const inside =
        (active !== null && (editor.view.dom.contains(active) || bar?.contains(active) === true)) ||
        bar?.querySelector('.toolbar-popover, .menu-popover') != null;
      setEditing(inside);
    });
  }, [editor]);
  useEffect(() => {
    const onFocus = () => {
      setEditing(true);
    };
    editor.on('focus', onFocus);
    editor.on('blur', settle);
    return () => {
      editor.off('focus', onFocus);
      editor.off('blur', settle);
      if (settleRef.current !== null) cancelAnimationFrame(settleRef.current);
    };
  }, [editor, settle]);

  // Mod+K in the editor opens the link field, as the Link button does.
  useEffect(() => {
    const dom = editor.view.dom;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      setLinkOpen(true);
    };
    dom.addEventListener('keydown', onKeyDown);
    return () => {
      dom.removeEventListener('keydown', onKeyDown);
    };
  }, [editor]);

  /** Runs a command with focus back in the editor, so the selection is kept. */
  const run = (command: (chain: ChainedCommands) => ChainedCommands) => {
    command(editor.chain().focus()).run();
  };

  const tabIndex = (name: Control) => (focused === name ? 0 : -1);

  const onKeyDown = (event: KeyboardEvent) => {
    // Only between the bar's own controls: keys inside a menu or panel are theirs.
    const index = controls.indexOf(controlOf(event.target) as Control);
    if (index === -1) return;
    const last = controls.length - 1;
    const moves: Record<string, number> = {
      ArrowRight: index === last ? 0 : index + 1,
      ArrowLeft: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    };
    const next = moves[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const name = controls[next];
    if (name === undefined) return;
    setFocused(name);
    toolbarRef.current?.querySelector<HTMLElement>(`[data-control="${name}"]`)?.focus();
  };

  const toggle = (
    name: Control,
    label: string,
    Icon: LucideIcon,
    pressed: boolean,
    command: (chain: ChainedCommands) => ChainedCommands,
    keys: string,
  ) => (
    <button
      data-control={name}
      tabIndex={tabIndex(name)}
      type="button"
      className="btn btn-ghost btn-icon toolbar-button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      aria-keyshortcuts={shortcut(keys)}
      onMouseDown={keepSelection}
      onClick={() => {
        run(command);
      }}
    >
      <Icon size={18} strokeWidth={1.75} aria-hidden />
    </button>
  );

  // A code block is the one block that is none of the four styles.
  const styleLabel = state.codeBlock
    ? 'Code block'
    : (STYLES.find((style) => style.block === state.block)?.label ?? 'Normal text');

  const commentButton =
    comment === null ? null : (
      <button
        data-control="comment"
        tabIndex={tabIndex('comment')}
        type="button"
        className="btn btn-ghost btn-icon toolbar-button"
        aria-label="Comment"
        title="Comment"
        aria-keyshortcuts="Control+Alt+M Meta+Alt+M"
        // Still focusable, so the arrow keys reach it, as in a toolbar they should.
        aria-disabled={comment.blocked || !state.commentable}
        onMouseDown={keepSelection}
        onClick={() => {
          if (!comment.blocked && state.commentable) comment.onComment();
        }}
      >
        <MessageSquarePlus size={18} strokeWidth={1.75} aria-hidden />
      </button>
    );

  if (commentOnly) {
    return (
      <div
        ref={toolbarRef}
        role="toolbar"
        aria-label="Formatting"
        className="toolbar"
        data-variant={phone ? 'bottom' : 'top'}
        style={phone ? ({ '--toolbar-inset': `${keyboardInset}px` } as CSSProperties) : undefined}
        onKeyDown={onKeyDown}
      >
        <Group>{commentButton}</Group>
      </div>
    );
  }

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label="Formatting"
      className="toolbar"
      data-variant={phone ? 'bottom' : 'top'}
      hidden={phone && !editing && !commentOnly}
      style={phone ? ({ '--toolbar-inset': `${keyboardInset}px` } as CSSProperties) : undefined}
      onKeyDown={onKeyDown}
      onFocus={(event) => {
        setEditing(true);
        const name = controlOf(event.target);
        if (name !== null) setFocused(name);
      }}
      onBlur={settle}
    >
      <Group>
        <Menu
          label="Paragraph style"
          buttonLabel={`Paragraph style: ${styleLabel}`}
          buttonClassName="btn btn-ghost toolbar-style"
          placement="below"
          buttonRef={markControl('style')}
          buttonTabIndex={tabIndex('style')}
          button={
            <>
              <span>{styleLabel}</span>
              <ChevronDown size={16} strokeWidth={1.75} aria-hidden />
            </>
          }
          entries={STYLES.map((style) => ({
            kind: 'radio',
            label: style.label,
            checked: state.block === style.block,
            onSelect: () => {
              run((chain) =>
                style.block === 'paragraph'
                  ? chain.setParagraph()
                  : chain.setHeading({ level: Number(style.block.slice(-1)) as 1 | 2 | 3 }),
              );
            },
          }))}
        />
      </Group>
      <Group>
        {toggle('bold', 'Bold', Bold, state.bold, (chain) => chain.toggleBold(), 'B')}
        {toggle('italic', 'Italic', Italic, state.italic, (chain) => chain.toggleItalic(), 'I')}
        {toggle(
          'underline',
          'Underline',
          Underline,
          state.underline,
          (chain) => chain.toggleUnderline(),
          'U',
        )}
      </Group>
      <Group>
        <ColorPicker
          kind="text"
          current={state.textColor}
          buttonRef={markControl('textColor')}
          tabIndex={tabIndex('textColor')}
          onPick={(color) => {
            run((chain) => chain.setTextColor(color));
          }}
          onClear={() => {
            run((chain) => chain.unsetTextColor());
          }}
        />
        <ColorPicker
          kind="highlight"
          current={state.highlight}
          buttonRef={markControl('highlight')}
          tabIndex={tabIndex('highlight')}
          keyShortcuts={shortcut('Shift+H')}
          onPick={(color) => {
            run((chain) => chain.setHighlightColor(color));
          }}
          onClear={() => {
            run((chain) => chain.unsetHighlight());
          }}
        />
      </Group>
      <Group>
        {toggle(
          'bulletList',
          'Bulleted list',
          List,
          state.bulletList,
          (chain) => chain.toggleBulletList(),
          'Shift+8',
        )}
        {toggle(
          'orderedList',
          'Numbered list',
          ListOrdered,
          state.orderedList,
          (chain) => chain.toggleOrderedList(),
          'Shift+7',
        )}
      </Group>
      <Group>
        <button
          ref={linkRef}
          data-control="link"
          tabIndex={tabIndex('link')}
          type="button"
          className="btn btn-ghost btn-icon toolbar-button"
          aria-label="Link"
          title="Link"
          aria-haspopup="dialog"
          aria-expanded={linkOpen}
          // A button that opens a dialog isn't also a toggle; being in a link shows visually.
          data-active={state.link !== null}
          aria-keyshortcuts={shortcut('K')}
          onMouseDown={keepSelection}
          onClick={() => {
            setLinkOpen((open) => !open);
          }}
        >
          <Link size={18} strokeWidth={1.75} aria-hidden />
        </button>
        {linkOpen && (
          <LinkPopover
            editor={editor}
            anchorRef={linkRef}
            current={state.link}
            onDone={() => {
              setLinkOpen(false);
            }}
          />
        )}
        {commentButton}
      </Group>
      <Group>
        <Menu
          label="More"
          buttonTitle="More"
          buttonClassName="btn btn-ghost btn-icon toolbar-button"
          placement="below"
          buttonRef={markControl('more')}
          buttonTabIndex={tabIndex('more')}
          button={<Ellipsis size={18} strokeWidth={1.75} aria-hidden />}
          entries={[
            {
              kind: 'checkbox',
              label: 'Strikethrough',
              checked: state.strike,
              onSelect: () => {
                run((chain) => chain.toggleStrike());
              },
            },
            {
              kind: 'checkbox',
              label: 'Inline code',
              checked: state.code,
              onSelect: () => {
                run((chain) => chain.toggleCode());
              },
            },
            {
              kind: 'checkbox',
              label: 'Code block',
              checked: state.codeBlock,
              onSelect: () => {
                run((chain) => chain.toggleCodeBlock());
              },
            },
            {
              kind: 'checkbox',
              label: 'Blockquote',
              checked: state.blockquote,
              onSelect: () => {
                run((chain) => chain.toggleBlockquote());
              },
            },
            {
              kind: 'checkbox',
              label: 'Checklist',
              checked: state.taskList,
              onSelect: () => {
                run((chain) => chain.toggleTaskList());
              },
            },
            {
              kind: 'item',
              label: 'Horizontal rule',
              onSelect: () => {
                run((chain) => chain.setHorizontalRule());
              },
            },
          ]}
        />
      </Group>
    </div>
  );
}

/** Which of the bar's controls an element is, by its `data-control`; null for anything else. */
function controlOf(target: EventTarget | null): Control | null {
  if (!(target instanceof HTMLElement)) return null;
  const name = target.dataset['control'];
  return (CONTROLS as readonly string[]).includes(name ?? '') ? (name as Control) : null;
}

/** Marks a button another component renders (a menu's, a picker's) as one of the bar's controls. */
const markControl = (name: Control) => (element: HTMLButtonElement | null) => {
  element?.setAttribute('data-control', name);
};

/** Pressing a toolbar button doesn't take focus or the selection from the editor. */
function keepSelection(event: { preventDefault: () => void }) {
  event.preventDefault();
}

function Group({ children }: { children: ReactNode }) {
  return <div className="btn-group joined toolbar-group">{children}</div>;
}
