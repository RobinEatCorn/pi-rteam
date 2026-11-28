import { existsSync, readFileSync, rmSync } from "node:fs";
import {} from "./types.js";
import { RteamError, asErrorMessage } from "./errors.js";
import { deepMerge, isPlainObject, writeFileAtomicSync, writeJsonAtomicSync, } from "./fs-utils.js";
import { loadEmployee, employeePaths, validateEmployeeMetadata } from "./employee.js";
import { removePresentationOverlay } from "./chat-presentation.js";
import { mergePermissions } from "./permissions.js";
import { computeToolAllowlist, mergeToolConfig } from "./tools.js";
import { agentExtensionIdentity, ensureRteamAgentExtension, installSkillFromDir, removeSkillFromEmployee } from "./scaffold.js";
import { parseThinkingLevel, validateDefaultThinkingLevelSetting } from "./thinking.js";
export function parseModelSpec(spec) {
    const trimmed = spec.trim();
    if (!trimmed)
        throw new RteamError("INVALID_INPUT", "Model must not be empty");
    const slash = trimmed.indexOf("/");
    if (slash > 0 && slash < trimmed.length - 1) {
        return { provider: trimmed.slice(0, slash), modelId: trimmed.slice(slash + 1) };
    }
    return { modelId: trimmed };
}
function readSettingsObject(settings) {
    return { ...settings };
}
function applyModelSetting(settings, model) {
    if (model === undefined)
        return { settings, changed: false };
    const next = { ...settings };
    let changed = false;
    if (model === null) {
        if ("defaultProvider" in next) {
            delete next.defaultProvider;
            changed = true;
        }
        if ("defaultModel" in next) {
            delete next.defaultModel;
            changed = true;
        }
        return { settings: next, changed };
    }
    if (model.provider !== undefined) {
        if (model.provider === null) {
            if ("defaultProvider" in next) {
                delete next.defaultProvider;
                changed = true;
            }
        }
        else {
            if (typeof model.provider !== "string" || model.provider.length === 0) {
                throw new RteamError("INVALID_INPUT", "model.provider must be a non-empty string or null");
            }
            if (next.defaultProvider !== model.provider) {
                next.defaultProvider = model.provider;
                changed = true;
            }
        }
    }
    if (model.modelId !== undefined) {
        if (model.modelId === null) {
            if ("defaultModel" in next) {
                delete next.defaultModel;
                changed = true;
            }
        }
        else {
            if (typeof model.modelId !== "string" || model.modelId.length === 0) {
                throw new RteamError("INVALID_INPUT", "model.modelId must be a non-empty string or null");
            }
            if (next.defaultModel !== model.modelId) {
                next.defaultModel = model.modelId;
                changed = true;
            }
        }
    }
    return { settings: next, changed };
}
function validateSettingsPatch(value) {
    if (value === undefined)
        return undefined;
    if (!isPlainObject(value)) {
        throw new RteamError("INVALID_INPUT", "settings patch must be a JSON object");
    }
    // `--setting defaultThinkingLevel=<level>` must not write an unreadable value
    // that pi would silently ignore.
    if ("defaultThinkingLevel" in value) {
        validateDefaultThinkingLevelSetting(value.defaultThinkingLevel);
    }
    return value;
}
function applyThinkingSetting(settings, thinking) {
    if (thinking === undefined)
        return { settings, changed: false };
    const next = { ...settings };
    if (thinking === null) {
        if (!("defaultThinkingLevel" in next))
            return { settings: next, changed: false };
        delete next.defaultThinkingLevel;
        return { settings: next, changed: true };
    }
    const level = parseThinkingLevel(thinking, "thinking");
    if (next.defaultThinkingLevel === level)
        return { settings: next, changed: false };
    next.defaultThinkingLevel = level;
    return { settings: next, changed: true };
}
export function updateEmployee(workspaceRoot, name, input, options = {}) {
    const employee = loadEmployee(workspaceRoot, name);
    const paths = employeePaths(workspaceRoot, name);
    const now = (options.now ?? new Date()).toISOString();
    const changed = [];
    const cacheInvalidation = [];
    const warnings = [...employee.warnings];
    const nextPermissions = input.permissions
        ? mergePermissions(employee.metadata.permissions, input.permissions)
        : employee.metadata.permissions;
    const permissionsChanged = JSON.stringify(nextPermissions) !== JSON.stringify(employee.metadata.permissions);
    if (permissionsChanged)
        changed.push("permissions");
    const nextTools = input.tools
        ? mergeToolConfig(employee.metadata.tools, input.tools)
        : employee.metadata.tools;
    const toolsChanged = JSON.stringify(nextTools) !== JSON.stringify(employee.metadata.tools);
    if (toolsChanged) {
        changed.push("tools");
        cacheInvalidation.push("Tool allowlist changed; restart running employee processes and recompute cached tool prefixes.");
    }
    const nextMetadata = validateEmployeeMetadata({
        ...employee.metadata,
        ...(input.description === undefined ? {} : { description: input.description }),
        updatedAt: now,
        permissions: nextPermissions,
        tools: nextTools,
    });
    let nextSettings = readSettingsObject(employee.settings);
    const settingsPatch = validateSettingsPatch(input.settings);
    if (settingsPatch) {
        nextSettings = deepMerge(nextSettings, settingsPatch);
        changed.push("settings");
    }
    const modelResult = applyModelSetting(nextSettings, input.model);
    nextSettings = modelResult.settings;
    if (modelResult.changed)
        changed.push("model");
    const thinkingResult = applyThinkingSetting(nextSettings, input.thinking);
    nextSettings = thinkingResult.settings;
    if (thinkingResult.changed)
        changed.push("thinking");
    if (modelResult.changed || thinkingResult.changed) {
        cacheInvalidation.push("Employee model/thinking override changed; running processes keep the previous value until their next chat/RPC start.");
    }
    const allowlist = computeToolAllowlist({ settings: nextSettings, employeeTools: nextTools });
    if (allowlist.errors.length > 0) {
        throw new RteamError("INVALID_SETTINGS", `Invalid tool configuration: ${allowlist.errors.map((entry) => entry.message).join("; ")}`);
    }
    warnings.push(...allowlist.warnings);
    const settingsChanged = JSON.stringify(nextSettings) !== JSON.stringify(employee.settings);
    if (settingsChanged && !changed.includes("settings"))
        changed.push("settings");
    if (settingsChanged) {
        cacheInvalidation.push("Employee settings changed; cached system prompt or tool prefixes may be stale.");
    }
    let agentsChanged = false;
    if (input.agentsMd !== undefined) {
        agentsChanged = input.agentsMd !== readTextOrUndefined(paths.agentsPath);
        if (agentsChanged) {
            changed.push("AGENTS.md");
            cacheInvalidation.push("AGENTS.md changed; cached system prompt prefixes may be stale.");
        }
    }
    const installSkills = input.skills?.install ?? [];
    const removeSkills = input.skills?.remove ?? [];
    if (installSkills.length > 0 || removeSkills.length > 0) {
        changed.push("skills");
        cacheInvalidation.push("Skill set changed; cached system prompt prefixes may be stale.");
    }
    // Validate current generation before touching configuration: update must never
    // make a broken generation pointer look healthy.
    if (!existsSync(employee.currentGenerationPath)) {
        throw new RteamError("GENERATION_MISSING", `Current generation file is missing: ${employee.currentGenerationPath}`);
    }
    try {
        const extension = ensureRteamAgentExtension(agentExtensionIdentity(workspaceRoot, name));
        if (extension.written)
            changed.push("agent-extension");
        if (extension.skippedCustom) {
            warnings.push({
                severity: "warning",
                code: "agent-extension-custom",
                message: `${extension.path} is custom; rteam left it untouched`,
            });
        }
        for (const skill of removeSkills)
            removeSkillFromEmployee(paths.employeeDir, skill);
        for (const skill of installSkills) {
            installSkillFromDir(paths.employeeDir, skill.sourceDir, skill.name);
        }
        if (agentsChanged && input.agentsMd !== undefined) {
            writeFileAtomicSync(paths.agentsPath, input.agentsMd, { overwrite: true, mode: 0o600 });
        }
        if (settingsChanged) {
            writeJsonAtomicSync(paths.settingsPath, nextSettings, { overwrite: true, mode: 0o600 });
        }
        writeJsonAtomicSync(paths.metadataPath, nextMetadata, { overwrite: true, mode: 0o600 });
    }
    catch (error) {
        if (error instanceof RteamError)
            throw error;
        throw new RteamError("INVALID_INPUT", `Update failed for "${name}": ${asErrorMessage(error)}`, { cause: error });
    }
    const updated = loadEmployee(workspaceRoot, name);
    if (!existsSync(updated.currentGenerationPath)) {
        warnings.push({
            severity: "warning",
            code: "generation-missing-after-update",
            message: `Current generation disappeared during update: ${updated.currentGenerationPath}`,
        });
    }
    return {
        employee: updated,
        changed,
        cacheInvalidation,
        warnings,
    };
}
function readTextOrUndefined(path) {
    if (!existsSync(path))
        return undefined;
    try {
        return readFileSync(path, "utf8");
    }
    catch {
        return undefined;
    }
}
export function fireEmployee(workspaceRoot, name, input = {}, options = {}) {
    const employee = loadEmployee(workspaceRoot, name);
    const paths = employeePaths(workspaceRoot, name);
    if (input.purge) {
        if (!input.confirmPurge) {
            throw new RteamError("PURGE_CONFIRMATION_REQUIRED", `Refusing to purge "${name}" without explicit confirmation`, { hint: "Re-run with --yes to delete the employee directory and all session history." });
        }
        try {
            rmSync(paths.employeeDir, { recursive: true, force: true });
        }
        catch (error) {
            throw new RteamError("INVALID_INPUT", `Could not purge employee "${name}": ${asErrorMessage(error)}`, {
                cause: error,
            });
        }
        // Best effort: drop the stable chat overlay too. The employee is gone either way,
        // and a leftover overlay only keeps a stale resume hint working.
        try {
            removePresentationOverlay(employee);
        }
        catch {
            // Overlay cleanup must never make purge fail.
        }
        return {
            name,
            employeeDir: paths.employeeDir,
            purged: true,
            active: false,
            ...(employee.metadata.firedAt ? { firedAt: employee.metadata.firedAt } : {}),
        };
    }
    const now = (options.now ?? new Date()).toISOString();
    const firedAt = employee.metadata.firedAt ?? now;
    if (employee.metadata.active || employee.metadata.firedAt === undefined || employee.metadata.firedAt === null) {
        const metadata = validateEmployeeMetadata({
            ...employee.metadata,
            active: false,
            firedAt,
            updatedAt: now,
        });
        writeJsonAtomicSync(paths.metadataPath, metadata, { overwrite: true, mode: 0o600 });
    }
    return {
        name,
        employeeDir: paths.employeeDir,
        purged: false,
        active: false,
        firedAt,
    };
}
//# sourceMappingURL=operations.js.map