/**
 * Aether UI entry: boots the runtime, the story (Surface 1) and the workbench (Surface 2),
 * and routes between them with shared-element transitions. Hash routes: #/story,
 * #/workbench, #/telemetry, #/audit (work identically in the hosted app and the extension).
 */

import './styles/tokens.css';
import './styles/base.css';
import './styles/story.css';
import './styles/workbench.css';
import { createAetherRuntime, type AetherRuntime } from '../firebase/runtime';
import { telemetryStore } from '../firebase/telemetry';
import { bindStatusPill, setActiveMode, type Route } from './header';
import { Story } from './story/story';
import { morphClose, morphOpen } from './transition';
import { $, toast } from './util/dom';
import { Workbench, type WorkbenchView } from './workbench/workbench';

const ROUTES: readonly Route[] = ['story', 'workbench', 'telemetry', 'audit'];
const parse = (hash: string): Route => {
  const r = hash.replace(/^#\/?/, '') as Route;
  return ROUTES.includes(r) ? r : 'story';
};

let runtime: AetherRuntime | null = null;
let workbench: Workbench | null = null;
let current: Route = 'story';
let storyScroll = 0;
let lastLaunchFrom: Element | null = null;
let pendingScenario: string | null = null;
let transitioning = false;

const storySurface = $('#surface-story');
const wbSurface = $('#workbench');

const runtimeReady = createAetherRuntime();
runtimeReady
  .then((rt) => {
    runtime = rt;
    for (const w of rt.warnings) console.info(`[aether] ${w}`);
    console.info(`[aether] backend=${rt.backend} simulation=${rt.simulation} cloud=${rt.cloudAvailable}`);
    telemetryStore.setState({});
  })
  .catch((e: unknown) => console.error('[aether] runtime failed to start', e));

const story = new Story({
  onLaunch(source, scenarioId) {
    lastLaunchFrom = source;
    pendingScenario = scenarioId;
    navigate('workbench');
  },
});

function navigate(route: Route): void {
  if (location.hash !== `#/${route}`) location.hash = `#/${route}`;
  else void apply(route);
}

async function ensureWorkbench(): Promise<Workbench | null> {
  if (workbench) return workbench;
  try {
    runtime = await runtimeReady;
  } catch {
    return null;
  }
  workbench = new Workbench(wbSurface, runtime);
  return workbench;
}

async function apply(route: Route): Promise<void> {
  if (transitioning) return;
  const from = current;
  const toWorkbench = route !== 'story';
  const fromWorkbench = from !== 'story';

  if (toWorkbench) {
    const wb = await ensureWorkbench();
    if (!wb) {
      toast('The runtime failed to start. See the console for details.');
      return;
    }
    current = route;
    setActiveMode(route);
    if (pendingScenario) {
      wb.loadScenario(pendingScenario);
      pendingScenario = null;
    }
    if (!fromWorkbench) {
      storyScroll = window.scrollY;
      transitioning = true;
      const source = lastLaunchFrom ?? document.querySelector(`.mode[data-mode="${route}"]`);
      await morphOpen(source, () => {
        storySurface.hidden = true;
        wbSurface.hidden = false;
        document.body.dataset.surface = 'workbench';
        document.body.classList.remove('past-story');
        story.setActive(false);
        wb.show(route as WorkbenchView);
        window.scrollTo(0, 0);
      });
      transitioning = false;
      wbSurface.focus({ preventScroll: true });
    } else {
      wb.show(route as WorkbenchView);
      window.scrollTo({ top: 0 });
    }
  } else {
    current = route;
    setActiveMode(route);
    if (fromWorkbench) {
      transitioning = true;
      await morphClose(
        () => $('#launch-cta'),
        () => {
          wbSurface.hidden = true;
          storySurface.hidden = false;
          document.body.dataset.surface = 'story';
          story.setActive(true);
          window.scrollTo(0, storyScroll);
        },
      );
      transitioning = false;
    }
  }
  lastLaunchFrom = null;
}

// Header wiring
$('#launch-cta').addEventListener('click', (e) => {
  e.preventDefault();
  lastLaunchFrom = e.currentTarget as Element;
  navigate('workbench');
});
for (const a of document.querySelectorAll<HTMLAnchorElement>('.mode')) {
  a.addEventListener('click', (e) => {
    e.preventDefault();
    if (current === 'story' && a.dataset.mode !== 'story') lastLaunchFrom = a;
    navigate(a.dataset.mode as Route);
  });
}
$('.brand').addEventListener('click', (e) => {
  e.preventDefault();
  navigate('story');
  if (current === 'story') window.scrollTo({ top: 0, behavior: 'smooth' });
});
bindStatusPill(
  () => runtime,
  () => {
    if (current === 'story') lastLaunchFrom = $('#status-pill');
    navigate('workbench');
  },
);
window.addEventListener('hashchange', () => void apply(parse(location.hash)));

const initial = parse(location.hash);
if (initial !== 'story') {
  // Deep link: open the workbench directly, without the morph.
  void (async () => {
    const wb = await ensureWorkbench();
    if (!wb) return;
    current = initial;
    setActiveMode(initial);
    storySurface.hidden = true;
    wbSurface.hidden = false;
    document.body.dataset.surface = 'workbench';
    story.setActive(false);
    wb.show(initial as WorkbenchView);
  })();
} else {
  setActiveMode('story');
}
