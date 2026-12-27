export function setText(element, value) {
  element.textContent = value;
}

export function restoreListFocus(list, checkId, scrollTop) {
  list.scrollTop = scrollTop;
  if (!checkId) return;
  [...list.querySelectorAll('[data-check-id]')]
    .find((button) => button.dataset.checkId === checkId)?.focus();
}
