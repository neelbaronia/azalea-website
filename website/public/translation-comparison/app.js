'use strict';

(() => {
  const byId = (id) => document.getElementById(id);
  const englishIds = ['human', 'neon', 'direct'];
  let data;
  let selectedIndex = 0;
  let selectedVersion = 'human';
  let view = 'compare';

  function readLocation() {
    const params = new URLSearchParams(location.search);
    const caseNumber = Number(params.get('excerpt') || 1);
    selectedIndex = Number.isInteger(caseNumber) && caseNumber > 0 && caseNumber <= data.examples.length ? caseNumber - 1 : 0;
    selectedVersion = englishIds.includes(params.get('version')) ? params.get('version') : 'human';
    view = params.get('view') === 'story' ? 'story' : 'compare';
  }

  function saveLocation() {
    const next = new URL(location.href);
    next.search = '';
    if (view === 'story') next.searchParams.set('view', 'story');
    else {
      if (selectedIndex) next.searchParams.set('excerpt', String(selectedIndex + 1));
      if (selectedVersion !== 'human') next.searchParams.set('version', selectedVersion);
    }
    history.pushState(null, '', next);
  }

  function makeParagraph(item) {
    const p = document.createElement('p');
    p.dataset.paragraphId = item.id;
    if (item.kind === 'note') p.classList.add('publisher-note');
    if (item.kind === 'heading') p.classList.add('story-title-paragraph');
    const runs = item.runs?.length ? item.runs : [{text: item.text}];
    if (runs.map((r) => r.text).join('') !== item.text) throw new Error('The paragraph formatting does not match its text.');
    for (const run of runs) {
      let node = document.createTextNode(run.text);
      for (const [condition, tag] of [[run.bold, 'strong'], [run.italic, 'em'], [run.underline, 'u'], [run.strike, 's'], [run.verticalAlign === 'superscript', 'sup'], [run.verticalAlign === 'subscript', 'sub']]) {
        if (condition) {
          const wrapper = document.createElement(tag);
          wrapper.append(node);
          node = wrapper;
        }
      }
      p.append(node);
    }
    return p;
  }

  function renderParagraphs(id, paragraphs) {
    const content = document.createDocumentFragment();
    for (const paragraph of paragraphs) content.append(makeParagraph(paragraph));
    byId(id).replaceChildren(content);
  }

  function renderVersions() {
    document.querySelectorAll('.mobile-versions button').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.version === selectedVersion));
    });
    document.querySelectorAll('.version-card').forEach((card) => {
      card.classList.toggle('selected', card.dataset.version === selectedVersion);
    });
  }

  function render() {
    const example = data.examples[selectedIndex];
    byId('excerpt-select').value = String(selectedIndex);
    byId('excerpt-count').textContent = `${selectedIndex + 1} of ${data.examples.length}`;
    byId('previous').disabled = selectedIndex === 0;
    byId('next').disabled = selectedIndex === data.examples.length - 1;
    for (const version of example.versions) renderParagraphs(`${version.id}-text`, version.paragraphs);
    byId('compare-panel').hidden = view !== 'compare';
    byId('story-panel').hidden = view !== 'story';
    for (const id of ['compare', 'story']) {
      const button = byId(`${id}-view`);
      button.classList.toggle('active', view === id);
      button.setAttribute('aria-pressed', String(view === id));
    }
    document.title = view === 'story' ? `${data.fullNeon.title} · Neon translation · Azalea` : `${example.title} · Translation samples · Azalea`;
    renderVersions();
  }

  function chooseExcerpt(index) {
    selectedIndex = index;
    render();
    saveLocation();
  }

  function chooseView(nextView) {
    if (view === nextView) return;
    view = nextView;
    render();
    saveLocation();
  }

  async function init() {
    try {
      const response = await fetch('/translation-comparison/site-data.json');
      if (!response.ok) throw new Error('Could not load the translation data.');
      data = await response.json();
      if (!Array.isArray(data.examples) || data.examples.length !== 6 || !Number.isInteger(data.story?.sourceParagraphCount) || data.story.sourceParagraphCount < 1 || data.fullNeon?.paragraphs?.length !== data.story.sourceParagraphCount) throw new Error('The sample data is incomplete.');
      const options = data.examples.map((example, index) => {
        const option = document.createElement('option');
        option.value = String(index);
        option.textContent = example.title;
        return option;
      });
      byId('excerpt-select').replaceChildren(...options);
      byId('story-title').textContent = data.fullNeon.title;
      renderParagraphs('full-story', data.fullNeon.paragraphs);
      readLocation();
      render();
      byId('load-status').hidden = true;
      byId('excerpt-select').addEventListener('change', (event) => chooseExcerpt(Number(event.target.value)));
      byId('previous').addEventListener('click', () => {if (selectedIndex > 0) chooseExcerpt(selectedIndex - 1);});
      byId('next').addEventListener('click', () => {if (selectedIndex < data.examples.length - 1) chooseExcerpt(selectedIndex + 1);});
      byId('compare-view').addEventListener('click', () => chooseView('compare'));
      byId('story-view').addEventListener('click', () => chooseView('story'));
      document.querySelectorAll('.mobile-versions button').forEach((button) => button.addEventListener('click', () => {
        selectedVersion = button.dataset.version;
        renderVersions();
        saveLocation();
      }));
      window.addEventListener('popstate', () => {readLocation(); render();});
      document.addEventListener('click', (event) => {
        const menu = document.querySelector('.download-menu');
        if (menu.open && (!menu.contains(event.target) || event.target.closest('a'))) menu.open = false;
      });
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') document.querySelector('.download-menu').open = false;
      });
    } catch (error) {
      byId('load-status').textContent = 'The reader could not load. Please refresh, or use the Word downloads above.';
      byId('load-status').setAttribute('role', 'alert');
      console.error(error);
    }
  }

  init();
})();
