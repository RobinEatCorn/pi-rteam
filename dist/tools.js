import { RteamError } from "./errors.js";
export const RTEAM_TOOL_NAME = "rteam";
/** Matches pi's built-in default selection. */
export const PI_DEFAULT_TOOL_NAMES = ["read", "bash", "edit", "write"];
/** Built-in tool names shipped by pi 1.7 (superset of the default selection). */
export const KNOWN_BUILTIN_TOOL_NAMES = [
    "read",
    "bash",
    "edit",
    "write",
    "grep",
    "find",
    "ls",
];
const BUILTIN_EXTENSION_TOOL_NAMES = ["codemode", "tool_search"];
function isModifier(entry) {
    return entry.startsWith("+") || entry.startsWith("-");
}
function diagnostic(severity, code, message, field) {
    return field === undefined ? { severity, code, message } : { severity, code, message, field };
}
function validateEntry(entry, field, diagnostics) {
    if (typeof entry !== "string" || entry.length === 0) {
        diagnostics.push(diagnostic("error", "tool-entry-invalid", `Tool entry must be a non-empty string`, field));
        return undefined;
    }
    if (entry !== entry.trim()) {
        diagnostics.push(diagnostic("error", "tool-entry-whitespace", `Tool entry must not have surrounding whitespace: "${entry}"`, field));
        return undefined;
    }
    if (entry.includes(",")) {
        diagnostics.push(diagnostic("error", "tool-entry-comma", `Tool entry must not contain a comma: "${entry}"`, field));
        return undefined;
    }
    if (isModifier(entry)) {
        const name = entry.slice(1);
        if (name.length === 0) {
            diagnostics.push(diagnostic("error", "tool-entry-empty-modifier", `Tool modifier has no name: "${entry}"`, field));
            return undefined;
        }
        if (name.includes("*")) {
            diagnostics.push(diagnostic("error", "tool-entry-pattern-modifier", `+name/-name entries must be exact tool names: "${entry}"`, field));
            return undefined;
        }
    }
    if (/\s/.test(entry)) {
        diagnostics.push(diagnostic("error", "tool-entry-whitespace", `Tool entry must not contain whitespace: "${entry}"`, field));
        return undefined;
    }
    return entry;
}
function readEntries(value, field, diagnostics) {
    if (value === undefined)
        return [];
    if (!Array.isArray(value)) {
        diagnostics.push(diagnostic("error", "tool-list-invalid", `${field} must be an array of strings`, field));
        return [];
    }
    const result = [];
    for (const [index, entry] of value.entries()) {
        const valid = validateEntry(entry, `${field}[${index}]`, diagnostics);
        if (valid !== undefined)
            result.push(valid);
    }
    return result;
}
function applyEntries(base, entries) {
    const tools = [...base];
    for (const entry of entries) {
        const modifier = entry[0];
        const name = isModifier(entry) ? entry.slice(1) : entry;
        if (modifier === "-") {
            const index = tools.indexOf(name);
            if (index !== -1)
                tools.splice(index, 1);
            continue;
        }
        if (!tools.includes(name))
            tools.push(name);
    }
    return tools;
}
/**
 * Resolve settings.defaultTools using pi's semantics:
 * plain names replace the default set; +name/-name modify the current set.
 */
export function resolveSettingsDefaultTools(settings, diagnostics = []) {
    if (settings.defaultTools === undefined)
        return [...PI_DEFAULT_TOOL_NAMES];
    const entries = readEntries(settings.defaultTools, "settings.defaultTools", diagnostics);
    const plain = entries.filter((entry) => !isModifier(entry));
    const base = plain.length > 0 ? plain : entries.length === 0 ? [] : [...PI_DEFAULT_TOOL_NAMES];
    return applyEntries(base, entries);
}
export function validateToolConfig(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new RteamError("EMPLOYEE_INVALID", "employee.json tools must be an object");
    }
    const record = value;
    const diagnostics = [];
    const allow = readEntries(record.allow, "employee.json tools.allow", diagnostics);
    const deny = readEntries(record.deny, "employee.json tools.deny", diagnostics);
    const extensions = readEntries(record.extensions, "employee.json tools.extensions", diagnostics);
    const errors = diagnostics.filter((entry) => entry.severity === "error");
    if (errors.length > 0) {
        throw new RteamError("EMPLOYEE_INVALID", errors.map((entry) => entry.message).join("; "));
    }
    return { allow, deny, extensions };
}
export function mergeToolConfig(base, patch) {
    if (!patch)
        return { ...base, allow: [...base.allow], deny: [...base.deny], extensions: [...base.extensions] };
    return {
        allow: patch.allow ? [...patch.allow] : [...base.allow],
        deny: patch.deny ? [...patch.deny] : [...base.deny],
        extensions: patch.extensions ? [...patch.extensions] : [...base.extensions],
    };
}
export function defaultToolConfig() {
    return { allow: [], deny: [], extensions: [RTEAM_TOOL_NAME] };
}
export function computeToolAllowlist(input) {
    const diagnostics = [];
    const tools = resolveSettingsDefaultTools(input.settings, diagnostics);
    const employeeTools = {
        allow: input.employeeTools?.allow ?? [],
        deny: input.employeeTools?.deny ?? [],
        extensions: input.employeeTools?.extensions ?? [],
    };
    const allow = readEntries(employeeTools.allow, "tools.allow", diagnostics);
    const deny = readEntries(employeeTools.deny, "tools.deny", diagnostics);
    const extensions = readEntries(employeeTools.extensions, "tools.extensions", diagnostics);
    for (const name of extensions) {
        if (!tools.includes(name))
            tools.push(name);
    }
    const afterExtensions = [...tools];
    const next = applyEntries(afterExtensions, allow);
    tools.splice(0, tools.length, ...next);
    const beforeDeny = new Set(tools);
    const afterDeny = applyEntries(tools, deny.map((entry) => `-${entry.startsWith("+") || entry.startsWith("-") ? entry.slice(1) : entry}`));
    tools.splice(0, tools.length, ...afterDeny);
    for (const name of deny) {
        const plain = name.startsWith("+") || name.startsWith("-") ? name.slice(1) : name;
        if (beforeDeny.has(plain)) {
            diagnostics.push(diagnostic("warning", "tool-conflict", `Tool "${plain}" is both enabled and denied; deny wins`));
        }
    }
    if (!tools.includes(RTEAM_TOOL_NAME)) {
        tools.push(RTEAM_TOOL_NAME);
        diagnostics.push(diagnostic("warning", "rteam-tool-forced", `The "${RTEAM_TOOL_NAME}" tool is required and was added to the allowlist`));
    }
    const deduped = [];
    for (const tool of tools) {
        if (deduped.includes(tool)) {
            diagnostics.push(diagnostic("warning", "tool-duplicate", `Duplicate tool entry "${tool}" was removed`));
            continue;
        }
        deduped.push(tool);
    }
    tools.splice(0, tools.length, ...deduped);
    const known = new Set([
        ...PI_DEFAULT_TOOL_NAMES,
        ...KNOWN_BUILTIN_TOOL_NAMES,
        ...BUILTIN_EXTENSION_TOOL_NAMES,
        RTEAM_TOOL_NAME,
        ...(input.knownTools ?? []),
        ...extensions,
    ]);
    for (const tool of tools) {
        if (tool.includes("*") || tool.startsWith("mcp__"))
            continue;
        if (!known.has(tool)) {
            diagnostics.push(diagnostic("warning", "tool-unknown", `Tool "${tool}" is not a known built-in or declared extension tool; ensure an extension registers it`));
        }
    }
    if (tools.length === 0) {
        diagnostics.push(diagnostic("error", "tool-list-empty", "The computed tool allowlist is empty"));
    }
    return {
        tools,
        diagnostics,
        errors: diagnostics.filter((entry) => entry.severity === "error"),
        warnings: diagnostics.filter((entry) => entry.severity === "warning"),
    };
}
/** Match a pi tool name against a deny entry (exact, or `*` glob). */
export function matchesToolPattern(pattern, name) {
    if (!pattern.includes("*"))
        return pattern === name;
    const source = pattern
        .split("*")
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*");
    return new RegExp(`^${source}$`).test(name);
}
export function computeTrustedToolPolicy(input) {
    const diagnostics = [];
    const employeeTools = {
        allow: input.employeeTools?.allow ?? [],
        deny: input.employeeTools?.deny ?? [],
        extensions: input.employeeTools?.extensions ?? [],
    };
    const allow = readEntries(employeeTools.allow, "tools.allow", diagnostics);
    const deny = readEntries(employeeTools.deny, "tools.deny", diagnostics);
    if (allow.length > 0) {
        diagnostics.push(diagnostic("warning", "trusted-allow-ignored", `Project trust is enabled, so tools.allow (${allow.join(", ")}) cannot act as a whitelist: pi's --tools hard filter would hide dynamically registered project tools. Deny-only semantics apply; use tools.deny (exact names or * globs) instead`, "tools.allow"));
    }
    let protectedRteam = false;
    const excludeTools = [];
    for (const entry of deny) {
        const name = entry.startsWith("+") || entry.startsWith("-") ? entry.slice(1) : entry;
        if (matchesToolPattern(name, RTEAM_TOOL_NAME)) {
            protectedRteam = true;
            diagnostics.push(diagnostic("warning", "tool-rteam-protected", `Deny entry "${entry}" would remove the required "${RTEAM_TOOL_NAME}" tool; it is ignored in trusted project mode`, "tools.deny"));
            continue;
        }
        excludeTools.push(name);
    }
    return {
        excludeTools,
        protectedRteam,
        diagnostics,
        errors: diagnostics.filter((entry) => entry.severity === "error"),
        warnings: diagnostics.filter((entry) => entry.severity === "warning"),
    };
}
//# sourceMappingURL=tools.js.map