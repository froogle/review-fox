import { layoutDiagram } from '../diagram/layout/diagramLayout';
import { fdnLayered } from './diagramFixtures';

export async function warmMap(): Promise<void> {
  await import('../diagram/DiagramCanvas');
  await layoutDiagram(fdnLayered);
}
