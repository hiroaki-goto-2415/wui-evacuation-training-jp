import './styles.css';
import { GameSession } from './game/GameSession';
import { resolveScenario, type ScenarioChoice } from './game/Scenario';
import { DebriefView } from './ui/DebriefView';
import { PlayView } from './ui/PlayView';
import { SetupView } from './ui/SetupView';
import { requireElement } from './ui/dom';
import { buildSanrikuVillage } from './world/maps/sanrikuVillage';

/** 画面遷移: 条件選択 → プレイ → 振り返り */
class App {
  private readonly root: HTMLElement;
  private readonly map = buildSanrikuVillage();
  private lastChoice: ScenarioChoice | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  showSetup(): void {
    new SetupView(this.root, this.lastChoice, (choice) => this.startGame(choice)).render();
  }

  private startGame(choice: ScenarioChoice): void {
    try {
      this.lastChoice = choice;
      const session = new GameSession(this.map, resolveScenario(choice));
      new PlayView(this.root, session, () => this.showDebrief(session)).start();
    } catch (e: unknown) {
      this.showError(e);
    }
  }

  private showDebrief(session: GameSession): void {
    try {
      const view = new DebriefView(
        this.root,
        session.debrief(),
        () => { if (this.lastChoice !== null) this.startGame(this.lastChoice); },
        () => this.showSetup(),
      );
      view.render();
    } catch (e: unknown) {
      this.showError(e);
    }
  }

  private showError(e: unknown): void {
    const message = e instanceof Error ? e.message : String(e);
    console.error(e);
    const box = document.createElement('div');
    box.className = 'card bad';
    box.textContent = `エラーが発生しました：${message}`;
    this.root.prepend(box);
  }
}

window.addEventListener('error', (ev) => console.error('未処理のエラー', ev.error));
new App(requireElement('app', HTMLElement)).showSetup();
