import { captain } from "./agents/captain.ts";
import { fixer } from "./agents/fixer.ts";
import { inspector } from "./agents/inspector.ts";
import { rehearser } from "./agents/rehearser.ts";
import { reporter } from "./agents/reporter.ts";

export const crew = [captain, rehearser, fixer, inspector, reporter] as const;
