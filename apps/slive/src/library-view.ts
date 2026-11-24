import type { LibraryCard, LibraryViewModel } from './contract';
import { setIcon } from './icons';
import { libraryMessages } from './messages';

const cards = new Map<string, HTMLButtonElement>();
let structure = '';
let categoriesSignature = '';

function cardElement(card: LibraryCard): HTMLButtonElement {
  let button = cards.get(card.deckId);
  if (!button) {
    button = document.createElement('button');
    button.type = 'button';
    button.className = 'deck-card';
    button.dataset.deckId = card.deckId;
    cards.set(card.deckId, button);
  }
  const key = JSON.stringify(card);
  if (button.dataset.content === key) return button;
  button.dataset.content = key;

  const cover = document.createElement('div');
  cover.className = 'deck-cover';
  const fallback = (): void => {
    const id = document.createElement('span');
    id.className = 'cover-fallback';
    id.textContent = card.deckId;
    cover.replaceChildren(id);
  };
  if (card.thumbnailUrl) {
    const image = document.createElement('img');
    image.alt = '';
    image.loading = 'lazy';
    image.src = card.thumbnailUrl;
    image.onerror = fallback;
    cover.append(image);
  } else fallback();

  const title = document.createElement('h3');
  title.textContent = card.title || card.deckId;
  const parts: Node[] = [cover, title];
  if (card.description) {
    const description = document.createElement('p');
    description.className = 'deck-description';
    description.textContent = card.description;
    parts.push(description);
  }
  const metaValues = [card.author, card.date, card.pages ? libraryMessages.pages(card.pages) : '']
    .map((value) => value.trim())
    .filter(Boolean);
  if (metaValues.length && card.title) {
    const meta = document.createElement('p');
    meta.className = 'deck-meta';
    meta.append(
      ...metaValues.map((value) =>
        Object.assign(document.createElement('span'), { textContent: value }),
      ),
    );
    parts.push(meta);
  }
  button.replaceChildren(...parts);
  return button;
}

function renderCategories(vm: LibraryViewModel): void {
  const navigation = document.getElementById('library-categories')!;
  const signature = JSON.stringify(vm.categories.map((item) => [item.key, item.label, item.count]));
  if (signature !== categoriesSignature) {
    categoriesSignature = signature;
    navigation.replaceChildren(
      ...vm.categories.map((item) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.libraryCategory = item.key ?? '';
        const count = document.createElement('span');
        count.textContent = String(item.count);
        button.append(item.label, count);
        return button;
      }),
    );
  }
  navigation.querySelectorAll<HTMLButtonElement>('button').forEach((button, index) => {
    const current = String(!!vm.categories[index]?.current);
    if (button.getAttribute('aria-current') !== current)
      button.setAttribute('aria-current', current);
  });
}

/** Reflects the library view model into the DOM. Idempotent; keeps focused cards in place. */
export function renderLibrary(vm: LibraryViewModel): void {
  renderCategories(vm);

  const banner = document.getElementById('library-banner')!;
  banner.hidden = vm.status !== 'error';
  const bannerText = document.getElementById('library-banner-text')!;
  if (bannerText.textContent !== libraryMessages.error)
    bannerText.textContent = libraryMessages.error;
  const bannerIcon = banner.querySelector<HTMLElement>('[data-icon]');
  if (bannerIcon) setIcon(bannerIcon, 'warn');

  const status = document.getElementById('library-status')!;
  const empty = vm.status !== 'loading' && vm.groups.every((group) => !group.cards.length);
  if (vm.status === 'loading') {
    if (!status.querySelector('.spinner')) {
      const spinner = document.createElement('span');
      spinner.className = 'spinner';
      spinner.setAttribute('aria-hidden', 'true');
      status.replaceChildren(spinner, libraryMessages.loading);
    }
  } else if (status.textContent !== (empty ? libraryMessages.empty : '')) {
    status.textContent = empty ? libraryMessages.empty : '';
  }

  const grid = document.getElementById('library-grid')!;
  const nextStructure = JSON.stringify(
    vm.groups.map((group) => [group.key, group.label, group.cards.map((card) => card.deckId)]),
  );
  const elements = vm.groups.map((group) => group.cards.map(cardElement));
  if (nextStructure !== structure) {
    structure = nextStructure;
    const focused = document.activeElement;
    grid.replaceChildren(
      ...vm.groups.map((group, index) => {
        const section = document.createElement('section');
        section.className = 'library-category';
        section.dataset.categoryKey = group.key;
        const heading = document.createElement('h2');
        const count = document.createElement('span');
        count.textContent = String(group.cards.length);
        heading.append(group.label, count);
        const list = document.createElement('div');
        list.className = 'category-decks';
        list.append(...elements[index]!);
        section.append(heading, list);
        return section;
      }),
    );
    if (focused instanceof HTMLElement && focused.isConnected && document.activeElement !== focused)
      focused.focus();
  }
  const visible = new Set(vm.groups.flatMap((group) => group.cards.map((card) => card.deckId)));
  for (const [id, button] of cards) {
    if (!visible.has(id)) continue;
    const opening = vm.openingDeckId === id;
    const busy = String(opening);
    if (button.getAttribute('aria-busy') !== busy) button.setAttribute('aria-busy', busy);
    if (button.disabled !== opening) button.disabled = opening;
    const selected = String(vm.selectedDeckId === id);
    if (button.dataset.selected !== selected) button.dataset.selected = selected;
    const cover = button.querySelector('.deck-cover')!;
    const spinner = cover.querySelector('.spinner');
    if (opening && !spinner) {
      const element = document.createElement('span');
      element.className = 'spinner';
      element.setAttribute('aria-hidden', 'true');
      cover.append(element);
    } else if (!opening) spinner?.remove();
  }
}
