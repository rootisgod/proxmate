(() => {
  const key = 'proxmate.manual-tests.v1';
  const boxes = [...document.querySelectorAll('article input[type=checkbox]')];
  const links = document.querySelectorAll('.guide-index li a');
  const progress = document.querySelector('progress');
  const resume = document.querySelector('#resume');
  const reset = document.querySelector('#reset');
  const status = document.querySelector('#save-state');
  progress.max = boxes.length;

  function update() {
    const count = boxes.filter(box => box.checked).length;
    progress.value = count;
    document.querySelector('#total').textContent = count + ' of ' + boxes.length + ' checks';
    reset.disabled = !count;
    const next = boxes.find(box => !box.checked);
    resume.hidden = !next;
    if (next) {
      resume.href = count ? '#' + next.id : '#windows';
      resume.textContent = count ? 'Next unchecked step ↓' : 'Start testing ↓';
    }
    for (const link of links) {
      const complete = !document.querySelector(link.hash + ' input:not(:checked)');
      link.classList.toggle('complete', complete);
      link.setAttribute('aria-label', link.textContent + (complete ? ', completed' : ''));
    }
  }

  function restore() {
    try {
      const saved = JSON.parse(localStorage.getItem(key) || '[]');
      for (const box of boxes) box.checked = Array.isArray(saved) && saved.includes(box.id);
    } catch {
      status.textContent = 'Could not load saved checks.';
    }
    update();
  }

  function save() {
    update();
    try {
      const checked = boxes.filter(box => box.checked).map(box => box.id);
      if (checked.length) localStorage.setItem(key, JSON.stringify(checked));
      else localStorage.removeItem(key);
      status.textContent = 'Saved in this browser only.';
    } catch {
      status.textContent = 'Storage unavailable. Changes last until you reload.';
    }
  }

  document.querySelector('#tests').addEventListener('change', save);
  reset.addEventListener('click', () => {
    if (!confirm('Clear all checkmarks in this browser? Your machines and jobs will stay untouched.')) return;
    for (const box of boxes) box.checked = false;
    save();
    resume.focus();
  });
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) restore();
  });
  window.addEventListener('pageshow', restore);
  restore();
  document.querySelector('#tracker').hidden = false;
  document.querySelector('#controls').hidden = false;
})();
