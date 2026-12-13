const guideIndex = document.querySelector('.guide-index details');
const compact = window.matchMedia('(max-width: 800px)');
guideIndex.open = !compact.matches;
compact.addEventListener('change', () => { guideIndex.open = !compact.matches; });
guideIndex.addEventListener('click', event => {
  if (compact.matches && event.target.closest('a')) guideIndex.open = false;
});

function highlightTopic() {
  for (const link of guideIndex.querySelectorAll('a')) {
    if (link.hash === location.hash) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}
highlightTopic();
window.addEventListener('hashchange', highlightTopic);

function enableCopy(button, example, status) {
  button.parentElement.hidden = false;
  button.addEventListener('click', async () => {
    if (navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(example.textContent);
        status.textContent = 'Copied.';
        return;
      } catch { /* A LAN dashboard or browser permissions may require manual copying. */ }
    }
    const range = document.createRange();
    range.selectNodeContents(example);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    status.textContent = 'Selected. Use your device’s Copy action.';
  });
}

const copyTask = document.querySelector('#copy-task');
if (copyTask) enableCopy(copyTask, document.querySelector('#member-join-example'), document.querySelector('#copy-status'));

for (const block of document.querySelectorAll('#tests pre')) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Copy commands';
  const feedback = document.createElement('span');
  feedback.setAttribute('role', 'status');
  const row = document.createElement('div');
  row.className = 'copy-task';
  row.append(button, feedback);
  block.after(row);
  enableCopy(button, block, feedback);
}
