# Proxmate workspace

## Interaction model

An administrator can build a machine, write a guest script or run it on an existing VM independently. A lab composes those same decisions into a portable definition. Saving a lab captures the selected script revisions. Deployment binds the definition to a specific server, resolves credentials and reviews the exact targets.

The process editor takes inspiration from the visible ordering and reusable steps in the [Octopus deployment process](https://octopus.com/docs/projects/deployment-process). Proxmate uses its existing machine roles, dependencies, guest scripts and pack format.

| Destination | Start here to | Completion |
| --- | --- | --- |
| Home | See running machines, node use, starred VMs and labs, recent sessions, timers and jobs | Open a normal destination or session chooser. Enable Open on startup to use Home for a bare dashboard URL in this browser |
| Inventory | Read node capacity, find guests by name or tag, sort by resource use, check backup age or select VMs for an operation | Read-only containers and archive checks, VM details or a review of the exact targets and destination |
| Create machine | Pick VM or reusable template, OS, installation source, software and ordered scripts | Save the reviewed build for reuse or confirm creation |
| Script library | Find a compatible script, inspect source and inputs, create a script or edit a saved one | A validated library entry available to builds, runs and labs |
| Run scripts | Choose existing targets and supply the missing guest logins, select scripts or paste a one-off | Review the actual targets and ordered steps, then run |
| Guest updates | List recent results, select running VMs with verified logins and review an update check or install | Queue once for the exact VM identities, retain requested snapshots and allow restarts only by choice |
| Labs | Define machine roles, ordered steps, shared public values, direct predecessor links and optional checks | Save or import a definition, then map and review a deployment. Approve any initial checkpoint separately. Inspect results, recheck or review power, reset and cleanup on a specific deployment |
| ISO library | Discover node and mounted ISO files, identify missing installers and check an individual candidate | Hand a checked source, its node and optional guest tools to Create machine |
| Activity | Search retained jobs, check the complete queue and investigate failed, interrupted or blocked roles | Inspect the log or deployment, or review recovery for that job |
| Credentials and Server settings | Manage guest logins and the connection to the hypervisor | Explicitly save the selected settings |

## Workspace colours

The dashboard, sign-in screen, script editor, Help and API reference share the colours in `static/theme.css`. Dark mode is the default. It pairs a slate-blue sidebar with deep navy work surfaces. Light mode uses ink blue, white and cool grey. A mint inset marks the current destination, including under More tools. Use the sidebar colour roles for new navigation controls. A distinct navigation surface follows [Carbon’s guidance on inline themes](https://www.carbondesignsystem.com/building-blocks/foundations/color/guidelines).

Proxmate’s contrast targets for the sidebar against the workspace are 7:1 in light mode and 2:1 in dark mode. Navigation text must also reach 4.5:1 on its own background. The UI suite checks these independently. [WCAG text contrast guidance](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)

## Implementation and verification plan

1. Establish the navigation, page headings, local icons, active states and responsive layout. Keep the advanced tools accessible. Primary pages get bookmarkable routes. Machine links retain their server identity.
2. Build from the machine definition and the script definition. The guided wizard owns installation and sizing. The script catalog owns platform, input types and defaults. One picker owns ordered selection, repeats and per-step input values in the three workflows.
3. Compose the lab editor from those definitions. Give existing-machine operations a distinct choice from provisioning a new guest. Editing a saved pack makes a copy using its embedded script definitions. A library edit or deletion must leave the original usable.
4. Distinguish filename discovery from installer inspection. List files for one node, check contents on request and carry the selected source unchanged into the wizard. Keep resource discovery and guest execution off the authoring path.
5. Exercise keyboard navigation, mobile layout, missing and empty states, frozen-pack and credential boundaries, exact media handoff and existing confirmations. Validate working browser controls as well as API responses before publishing.

## Guided builds and Windows domain labs

**Keep this VM** appears for a single new working VM. It defaults to indefinite retention. A timed build defaults to graceful shutdown, with an explicit deletion choice and typed name confirmation. Saving or exporting the settings leaves out the lifetime. On success, one deadline appears in local time on the VM, Home and Schedules. Extend adds time to the displayed deadline. Keep VM cancels the pending action without changing Proxmox.

**Labs → Blueprints** opens a searchable gallery of unbound designs. Filter by total guest memory, inspect media and operator steps, then open an independent copy in the usual designer. Lab tabs have distinct links. Creating, saving and exporting a design is separate from approving deployment to local machines.

**Review now** checks a plain machine directly. **Software & scripts** opens optional settings, packages and the shared step picker. Back follows the path taken. Earlier step names reopen editing. Editing invalidates the displayed review and requires fresh approval. Changing quantity or purpose retains incompatible domain steps and explains the correction before submitting.

**Windows domain lab** leads from Create machine or Labs to a two-machine definition. The starter fills in both names, the single domain name, promotion and the member dependency. A staged desktop helper leaves joining to an operator. Automatic membership verifies the join before running extra member scripts. Both paths allow ordered extras. **Edit machines & step order** opens the full designer with those same steps and inputs.

The embedded script editor uses the selected guest platform. **Edit a copy** brings a starter or saved script’s source and input definitions into that editor. It never reuses the original script ID. **Save & add** creates a reusable library script immediately and inserts it into the current sequence. **Add detected inputs** lets the author review names, labels and defaults for Ansible arguments. Ordinary inputs are public configuration. Only password-typed built-ins have secret prompts.

**Save lab** stores a portable definition. **Save & set up** also opens the destination form. Matching ISO definitions can share installer and placement choices. Names, logins and prompts remain per machine. Eligible members can opt into the controller's verified address for DNS at deployment. Returning from review keeps non-secret bindings and requests fresh credentials. Only **Deploy lab** submits an approved review. The deployment puts progress, logs and any operator step before independent inspection and power controls.

Keep network choice, approved guest addresses and any Windows desktop override in **Set up lab**. Default to current placement. Show an existing dedicated bridge or offer a new private network only for suitable installers. Keep infrastructure changes and their approvals out of the portable definition.

**Home** and **Labs → Deployments** open the same bookmarkable deployment. Lead with live destinations and usable actions. Keep role logs and the manual cleanup preview available. Preserve completed work on failure. Review guest retries, unstarted roles and partial removal independently. Never treat a retry as approval to start a blocked dependent.

Keep local setup checks separate from **Test my lab…**, which reviews the actual clients, servers and saved logins for an on-demand test. The practice walkthrough explains which steps require an ordinary user. No sample account is enabled automatically.

Both Run scripts and the library shortcut select running VMs with the same searchable picker. It shows hidden selections, clears stale machine identities and leaves the exact targets and step order visible at review.

## Inventory and deployment controls

Search with Ctrl+K, Cmd+K or slash outside editable controls and dialogs. Search covers machines, VM IDs and tags, connection choices, saved labs, saved builds and workspace actions. Arrow keys move the highlight, Enter opens the result and Escape dismisses search. The notification bell opens recent job results. Browser preferences are scoped to the selected server.

The machine overview offers notes backed by the ordinary reviewed settings edit. Personalise controls a local icon and temporary suppression of routine Health findings. Urgent or incomplete findings, timer execution and job history remain visible or active. Hardware → Create similar uses current supported sizes or a matching original guided build, with a fresh login choice and new review. Troubleshoot runs identity-checked local rules. Its optional service check never signs in. Failed job guidance uses recognised log messages and links back to the retained evidence.

Inventory refreshes read cluster resources. Backup scans run on request. Filters keep selections and show the hidden count. A changed machine name, missing VM or changed node clears the affected selection. Templates and containers stay outside bulk VM operations. The backup review lists every target, destination and reported free space before confirmation.

Power controls belong to a specific deployment. They use the original dependency order, reversed for shutdown. Existing script targets appear as untouched. The review distinguishes unchanged guests from the actual changes. Only confirmation queues a job, tracked in Activity separately from deployment progress. Opening a deployment, inspecting its machines or reviewing a change cannot start work.

## Boundaries for future features

Add a machine setting to its authoritative provisioning model and define how it travels in a pack when portable. Add a script input to its catalog schema so each picker receives the same contract. Destination credentials, local media IDs and existing-guest identity are resolved during deployment. An operator can inspect or save a design without starting a job. Reuse local visual components and the established review flow when adding a screen.
