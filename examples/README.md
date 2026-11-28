# Neutral employee examples

These files show **how** to configure an employee profile. They deliberately do
not assign a job title, manager, team, or reporting relationship. Choose the
employee's purpose yourself.

An employee profile is a normal pi `agentDir` profile. The authoritative file is
the generated `.rteam/employees/<name>/employee.json`, so do not copy an
`employee.json` template over it. Create the profile with `rteam recruit`, then
apply the settings and instructions you want.

## Walkthrough

```bash
rteam init

rteam recruit alice \
  --model deepseek/deepseek-flash \
  --description "Neutral example employee" \
  --agents examples/neutral-employee/AGENTS.md \
  --skill examples/neutral-employee/skills/example-skill

# Merge the example settings after recruit. Review the model, tools, and
# compaction values before keeping them.
cp examples/neutral-employee/settings.json .rteam/employees/alice/settings.json

rteam show alice
rteam history alice
```

Replace `deepseek/deepseek-flash` with any provider/model available in your pi
installation. The example settings file is a starting point, not a requirement.

## Configure permissions

Permissions are per employee. The defaults are `delegate`, `consult`, and
`compactSelf`; `compactOthers` and `manage` are off.

```bash
# Allow this employee to compact other employees and manage profiles.
rteam update alice \
  --permission compact-others=true \
  --permission manage=true

# Turn a permission off again.
rteam update alice --permission manage=false
```

No role is implied by the permission names. A company can grant or withhold
them in any combination.

## Configure tools

`settings.json` supplies the base selection; `employee.json` supplies the
employee-specific additions and removals. `rteam` is always added to the
effective list.

```bash
# Start with the read-only tools and remove shell access.
rteam update alice \
  --tool-deny bash \
  --tool-extension rteam

# Add a custom extension tool that is registered by a profile extension.
rteam update alice \
  --tool-extension rteam \
  --tool-extension my_extension_tool
```

`--tool-deny` and `--tool-extension` replace their respective list. Include
`rteam` explicitly when replacing `tools.extensions`; the core will force it
anyway and report a diagnostic.

## Configure a model

```bash
rteam update alice --model provider/model-id
rteam update alice --clear-model
```

The model is an employee setting. Changing it does not create a generation and
does not erase the session. It may invalidate provider prompt caching.

## Install or remove a skill

```bash
rteam update alice --skill examples/neutral-employee/skills/example-skill
rteam update alice --remove-skill example-skill
```

A skill directory must contain `SKILL.md`.

## Compact

Automatic compaction is off by default. Enable it only when you want long
sessions to create new generations automatically:

```bash
rteam update alice --setting compaction.enabled=true
rteam update alice --setting compaction.reserveTokens=100000
rteam update alice --setting compaction.keepRecentTokens=20000
```

Use `rteam compact alice` for a deliberate manual generation transition.
Every real compaction creates one archived generation and switches the current
pointer to the new generation.
