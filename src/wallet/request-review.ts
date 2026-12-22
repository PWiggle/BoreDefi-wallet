import { checkAddress, checkSite, type AddressReputation } from './goplus';
import { addressesToCheck, assessShield } from './shield';
import { simulationEffects } from './tx-simulate';
import type { ProtectedVerdict } from './protected-guard';
import { evaluateProtectedRequest } from './protected-runtime';
import { previewRequest } from './tx-preview-runtime';
import type { TxPreview } from './tx-simulate';

/**
 * One call for every dApp request (WalletConnect + in-app Browser): simulate it, build the plain-words preview,
 * and run the protected-asset guard with the simulation's findings. wc-sign recomputes the same verdict (cached
 * simulation) right before the key signs.
 */
export async function reviewDappRequest(input: {
  method: string;
  params: unknown[];
  chainId: number;
  owner: string;
  /** The site asking (peer URL). Enables the site check. */
  origin?: string | null;
}): Promise<{ verdict: ProtectedVerdict | null; preview: TxPreview }> {
  const staticVerdict = await evaluateProtectedRequest(input);
  const { preview, simulation } = await previewRequest({ ...input, blind: staticVerdict?.blind });
  const verdict = simulation ? await evaluateProtectedRequest({ ...input, simulation }) : staticVerdict;
  return { verdict, preview: await withShield(input, preview, simulation) };
}

async function withShield(
  input: { method: string; params: unknown[]; chainId: number; owner: string; origin?: string | null },
  preview: TxPreview,
  simulation: Awaited<ReturnType<typeof previewRequest>>['simulation'],
): Promise<TxPreview> {
  try {
    const effects = simulationEffects(simulation, input.owner);
    const targets = addressesToCheck({ method: input.method, params: input.params, effects, owner: input.owner });
    const [reps, site] = await Promise.all([
      Promise.all(targets.map(async (a) => [a, await checkAddress(input.chainId, a)] as const)),
      input.origin ? checkSite(input.origin) : Promise.resolve(null),
    ]);
    const reputation: Record<string, AddressReputation> = Object.fromEntries(reps);
    const shield = assessShield({
      method: input.method,
      params: input.params,
      owner: input.owner,
      origin: input.origin,
      effects,
      simulated: simulation?.kind === 'simulated',
      simulationFailed: preview.willFail,
      checkFailed: preview.status === 'unavailable' || simulation?.kind === 'unavailable',
      reputation,
      siteReputation: site,
    });
    const lines = shield.findings.map((f) => ({ tone: 'danger' as const, text: f.text }));
    if (shield.level === 'clear' && !shield.checkFailed) return { ...preview, shield };
    return { ...preview, shield, lines: [{ tone: 'danger' as const, text: shield.headline }, ...lines, ...preview.lines] };
  } catch {
    const shield = assessShield({
      method: input.method,
      params: input.params,
      owner: input.owner,
      origin: input.origin,
      effects: [],
      simulated: false,
      checkFailed: true,
    });
    return {
      ...preview,
      shield,
      lines: [{ tone: 'danger' as const, text: shield.headline }, ...preview.lines],
    };
  }
}
