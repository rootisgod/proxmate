# Proxmate

Proxmate is a self-hosted dashboard for the jobs you repeat in a Proxmox VE homelab. Say you need a fresh Windows web server for the weekend. Pick a Server ISO, choose IIS and 7-Zip, review the build, and save it. Next weekend you can build another one from those saved settings. The dashboard can live in an LXC on the same Proxmox node it manages.

[Install on Proxmox](#quickstart-run-proxmate-on-your-proxmox-server) · [Update an existing install](#update-an-existing-install) · [See the dashboard](#dashboard-tour) · [Run from source](#run-from-source)

![Create machine showing Windows Server, Ubuntu, Debian and Rocky Linux, two saved builds and two templates ready to clone.](docs/screenshots/create-machine.png)

### What you can do

- **Build a machine the way you like it.** Run an unattended Windows Server install with Chocolatey packages and WinRM, or bring up Ubuntu Server LTS, Debian or Rocky Linux with packages and SSH ready. When you have a base worth keeping, prepare a reusable template and clone it.
- **Look after the machines you already have.** Inventory discovers guests across your nodes. Select one or several, pick an Ansible task, PowerShell script or shell script for their platform, and fill in its inputs. Proxmate uses saved guest logins and tracks each run in Activity.
- **Rebuild an entire test lab.** Start with **Windows domain lab** for a controller and member, or design your own machines, choose which one starts first, and give each its own setup steps. Export the lab and its custom scripts together. On another cluster, choose local media, placement and credentials before deploying.
- **Keep the work you put into the dashboard.** Dashboard backup in v0.7.0 and later can recover scripts, labs, credentials and job history from one passphrase-encrypted file. A portable export lets you take selected definitions to a different cluster. [Backup and restore guide](docs/dashboard-backups.md)

Proxmate runs on your LAN with a local administrator login. If you prefer to automate from a terminal or coding agent, the HTTP API lets you discover available media, review a build and follow its job through completion. [API examples](#api) · [Provisioning guide for agents](static/llms.txt)

## Quickstart: run Proxmate on your Proxmox server

Proxmate can manage the same Proxmox VE node that hosts it. The installer creates a dedicated, unprivileged Debian 13 LXC, installs Docker **inside the LXC**, and starts the dashboard automatically when the node boots.

On an amd64 Proxmox VE node with Debian 13 template support, open **Shell** as root and paste this one command. You need a DHCP-enabled management LAN, 32 GiB of container storage and outbound HTTPS. The installer shows the new CT ID, storage and bridge and asks before creating anything.

```sh
curl -fsSL https://github.com/rootisgod/proxmate/releases/latest/download/install-proxmox-lxc.sh -o /root/proxmate-install.sh && bash /root/proxmate-install.sh
```

When setup finishes, open the printed dashboard URL and run the printed `pct exec` command to read your generated password. In **Server settings**, enter the Proxmox URL and realm-qualified account, select **Test connection**, then **Save & connect**. Check **Inventory** for your guests.

The installer downloads the matching Compose file and release image. If the registry pull fails, it downloads and checks the same image from GitHub Releases. For a preview, append `--plan` to the command. If setup stops after creating the CT, use the printed retry command for that CT. [Inspect the installer source](scripts/install-proxmox-lxc.sh) · [Custom storage, networking and manual installation](docs/install-proxmox-lxc.md)

## Update an existing install

**Open the existing Proxmate LXC's Console** in Proxmox and sign in as root. Running the installer on the node again would create another LXC. Before upgrading, pause recurring schedules and backup policies, allow jobs in **Activity** to finish, and back up the CT and any separately mounted data. With v0.7.0 or later, you can also download a **Complete dashboard** backup from **Resources → Backup & restore**.

Paste this command in the CT. It also upgrades installations created with v0.6.0.

```sh
curl -fsSL https://github.com/rootisgod/proxmate/releases/latest/download/install-proxmox-lxc.sh -o /root/proxmate-install.sh && bash /root/proxmate-install.sh --update
```

The updater checks the installed image, stages the latest stable release and checks for all queued, running or waiting jobs before stopping the dashboard. If the queue is busy, retry after the jobs finish. It keeps the data volume, dashboard login, ISO path and port, and waits for a healthy dashboard. Sign in at the usual URL, check **Inventory** and a saved script or lab, then resume schedules and policies. In v0.7.0 and later, **Updates** at the foot of the sidebar shows the installed build, release notes and a copyable command.

**If startup fails**, use `cd /opt/proxmate && docker compose logs --tail=100 proxmate`. The previous release file is saved as `compose.previous.yaml`. If the release notes confirm data compatibility, run `cp -p compose.previous.yaml compose.yaml && docker compose up -d --wait` from that directory. If compatibility is unknown or a migration requires older data, restore the pre-update CT backup and its matching data and encryption key. [Recovery guide](docs/dashboard-backups.md)

**Other installations.** A Linux Docker host using the release layout in `/opt/proxmate` can run the same updater as root. For a source checkout, back up the installation, wait for idle Activity and run `git pull --ff-only && docker compose up -d --build --wait` from the branch you track. [Release notes](https://github.com/rootisgod/proxmate/releases) · [Project status](STATUS.md) · [Roadmap](PLAN.md#future-features)

## Dashboard tour

**Home** brings together resource use, favourites, recent sessions, upcoming timers and jobs. Choose **Open on startup** to make it this browser's landing page for the selected server. Star machines in Inventory and saved lab packs in Labs. Use **Ctrl+K**, **Cmd+K** or **/** outside forms for search and shortcuts. Use the bell for recent job notifications.

**Temporary VMs** let you choose how long to keep a single new machine. Under **Create machine → Keep this VM**, choose one hour to a week. The clock starts after a successful build. Shutdown keeps the disks. Permanent deletion requires typing the reviewed name. Extend the deadline or choose **Keep VM** on Home, the VM or Schedules before it queues. Missed windows, protection, a changed identity or a failed graceful shutdown retain the VM. Saved builds keep no timer.

**Guest updates** checks up to 20 running VMs with verified logins. Check Windows security and critical updates or Linux package upgrades via APT or DNF, then review installation separately. Pre-update snapshots default on and restarts default off. Review individual results in Activity and the last check time, remaining count and restart status in Guest updates. Proxmate never runs a scan simply because you opened the page.

On a VM, **Personalise** picks an icon and temporarily hides routine Health findings in this browser. Urgent and incomplete checks stay visible. **Overview → Edit notes** uses the normal reviewed Proxmox settings change. **Hardware → Create similar** opens a fresh guided build from current sizing or, where available, the original build. It leaves disk contents and existing connections on the source.

These screenshots show the current source build with example homelab data.

**Inventory.** Here, the DNS and monitoring VMs are selected for the same script run. You can see their host nodes, power state and allocated resources before you act.

![Dark Inventory showing six VMs, CPU, RAM and VM storage usage, with home-dns and monitoring selected for Run script.](docs/screenshots/inventory.png)

**Script library.** This Windows Ansible task creates a folder. Expand its source to see exactly what it runs and the default folder name, then run it on a guest, use it in a lab, or save your own copy.

![Script library in dark mode showing the Windows tools-folder task, its LabTools default, the Ansible source and a PowerShell starter script.](docs/screenshots/script-library.png)

**Windows domain lab.** Start in **Create machine** or **Labs**. Here, the member server `apps01` waits for `dc01` and its steps to succeed. An Ansible step creates `C:\OpsTools` on the member. With **Finish on the member** selected, an administrator completes the domain join from the desktop once DNS is ready.

![Windows domain lab design showing dc01, apps01 and the Create a tools folder step with OpsTools entered.](docs/screenshots/lab-process.png)

## Back up or move a dashboard

Dashboard backup and restore is available from v0.7.0. Open **Resources → Backup & restore**. **Complete dashboard** protects application data, credentials and history in one passphrase-encrypted file. **Portable configuration** moves selected scripts, labs and reusable builds to a different cluster. Preview the file on the destination before applying it. See the [backup and restore guide](docs/dashboard-backups.md) for recovery scope, exclusions and verification.

## Run from source

Docker Compose is required. Copy `.env.example` to `.env`, set your ISO directory, and create `.env.admin` containing a separate, strong password for the Proxmate dashboard. This ignored file is mounted as a Docker secret. A Proxmox password file is no longer required for a new installation.

```sh
docker compose up -d --build
```

Open **http://localhost:8088** (or `http://YOUR-DOCKER-HOST:8088` from your LAN), and sign in with `.env.admin`. Use `PORT` in `.env` to change the host port. The container always listens on 8080. Allow LAN traffic through your host firewall as appropriate.

Choose **Help** above **API documentation** in the sidebar for step-by-step homelab guides. Open it alongside a build to follow the Windows, Linux, Ansible and reusable lab examples. [Open Help on the default local dashboard](http://localhost:8088/help).

Choose **Help → Manual lab tests** for [ten end-to-end walkthroughs and ten failure and retry checks](http://localhost:8088/static/manual-tests.html). Checkmarks stay in your browser. The checklist never submits jobs.

Choose **Server settings** in the sidebar. Enter the HTTPS address, username including realm (for example `root@pam`) and password. **Test connection** checks API authentication and visible nodes without saving. **Save & connect** tests again and stores the connection encrypted in the data volume. Passwords are never returned by the API; a blank password retains the existing value only for the same address and username. TLS verification defaults on; explicitly uncheck it only for a trusted LAN server with a self-signed certificate. HTTPS is required. SSH fingerprint and username are separate optional settings; verify the SHA256 fingerprint independently from the server console. Linux image builds and advanced hypervisor scripts require SSH access using the saved password. The connection test checks the HTTPS API only.

**Disconnect** disables Proxmate operations without stopping or changing VMs. Finish queued, waiting and running jobs and disable schedules and backup policies before disconnecting or editing the connection. Reconnect using the saved fields. To use another server, enter its details and tick **Replace the server**. This archives the old server's VM connections, groups, recipes, schedules, template/recovery metadata and reviewed plans. Your scripts, guest credentials and job history remain. Also tick replacement if a different machine reuses the old address. Archives are encrypted in the data volume; restoring them currently requires manual administration. There is one configured server, not a multi-server selector.

Upgrade from environment-based configuration: retain the existing `.env` and `.env.password`, explicitly set `PROXMOX_URL` to your current server address in `.env`, then run `docker compose -f compose.yaml -f compose.legacy.yaml up -d --build` once. Startup imports the existing connection locally, without contacting Proxmox, only when no saved connection exists. After checking **Server**, run `docker compose up -d --no-build` to remove the legacy password mount. Saved UI settings take precedence thereafter. Keep the data volume and its session key together; losing the key makes saved credentials unreadable.

## Build machines

### Find your workflow

Proxmate opens in **Dark** mode unless this browser has a saved preference. Use **Appearance** in the top bar to choose **Dark**, **Light** or **System**. System follows your device. The choice applies to open dashboard tabs, sign-in, the script editor, Help and the API reference. If you previously used the automatic default, choose **System** once to keep following your device.

**Inventory** shows discovered VMs and templates. **Create machine** starts a guided build. **Script library** is the place to create, edit and inspect scripts. Open **Run scripts** to apply an ordered sequence to existing guests. Find running VMs by name, tag, node or ID and use **Show → Selected** to check the list. Clear the search to include all selected machines. The same step picker in builds and labs lets you search compatible scripts, use them more than once and set inputs for each occurrence.

**ISO library** lists files in the Proxmate ISO folder and ISO storage available to the selected Proxmox server. Choose **Copy to Proxmox storage…** to copy a file ahead of time. Guided builds copy installers when needed. **Check installers** inspects up to one candidate per supported OS. Individual files can also be checked, including the Windows editions and their guest-tools compatibility. Start a build from the checked file to carry its node and media choices across.

**Add ISO** accepts browser uploads up to 16 GiB or downloads from built-in Ubuntu, Debian, Rocky Linux and VirtIO feeds. Review the release, SHA-256 and destination before saving. Published SHA-256 values are checked when available. Without an expected value the job reports a calculated hash only. **Details** lists guest, template and snapshot references and offers a checksum job or confirmed removal of unused media. Allow temporary dashboard disk space for a full image plus 512 MiB free. If using a reverse proxy, allow 4 MiB request bodies. Staged uploads are local to one dashboard process and disappear on restart.

**Windows Server 2025 trial** opens the English (US) evaluation image in ISO library. [Register with Microsoft](https://www.microsoft.com/en-us/evalcenter/evaluate-windows-server-2025) and review the [evaluation terms](https://www.microsoft.com/content/dam/microsoft/usetm/documents/windows-server/2025-datacenter-and-standard/retail/UseTerms_Retail_WindowsServer2025_DatacenterAndStandard_English.pdf#page=8) and terms supplied with the software. Use it for evaluation only, outside production. Microsoft specifies a 180-day evaluation and online activation within the first 10 days. A short VM lifetime does not grant use rights. Review the pinned build, size and storage, confirm registration and intended use, then choose **Download ISO**. Supply an independent SHA-256 for comparison. Once saved, check the installer with a compatible VirtIO ISO and select an evaluation edition in Create machine or Labs. Proxmate does not register, activate or extend the trial for you.

### Create and share a lab

For a Windows pair, choose **Create machine → Windows domain lab** or open the same starter in **Labs**. Enter a new forest name once. The starter prepares `dc01` and `member01` and waits for promotion and all controller scripts before starting the member. Expand **Add script** on either machine to customise it. **Edit machines & step order** opens the full designer with your choices.

- **Finish on the member** is the default. Proxmate puts `Join-LabDomain.ps1` on the public desktop. After the builds succeed, point the member’s DNS at the controller, run the helper as administrator and enter a join credential. Extra member scripts run before that manual step.
- **Join automatically** takes a short domain account name. Supply its password at setup. The account must have join rights by then. Proxmate restarts the guest if needed and verifies the secure channel before running extra member scripts. Keep network DNS if it already resolves the domain. Otherwise choose **Use dc01 for DNS** to replace IPv4 DNS on the new member’s single active adapter with the controller’s verified address. Arrange a stable address for the controller separately. See the [domain lab walkthrough](static/help.html#domain-lab).

Start under **Labs → Blueprints** for editable examples including a domain controller and member, a three-machine office, a small Nginx server and a mixed Linux lab. Search by software and filter by total RAM. **Setup details** lists what you need and what you finish manually. **Use blueprint** opens an independent draft. A saved copy can be exported before any infrastructure is selected.

For AD practice, choose **Practice directory** for one domain controller or **Small business** for a controller, file server, IIS intranet and Windows Server practice desktop. Set the domain, company name and staff count once. For members joining the same new domain through its controller, you can enter the join account password once at setup. Each VM keeps its own guest login. The default is 50 fictional users in five departments. They start disabled. Set an individual password before enabling one. The full business lab includes group permissions, H: drive assignments, sample files and a screen saver policy scoped to the practice OU.

In **Scripts**, choose **Ask once at setup** to share a public input. A bundled Ansible text input can also receive a preceding VM’s verified IPv4 address or hostname. Set **Settings & order → Starts after** first. Try **Web & database** and check `/etc/lab-database.env` on the web server. PostgreSQL access and application configuration are separate exercises.

Under **Scripts → Readiness checks**, select the local services to verify after deployment. **View deployment** shows each result. Use **Check again…** with verified guest logins to repeat the checks. For an all-new working lab, **Save a clean reset point** is optional. Approve the extra shutdown, generated Windows answer ISO cleanup, disk snapshots and restart at review. Failure of a check prevents the automatic checkpoint. Use snapshot-capable storage and keep independent backups.

For a different layout, open **Labs → Create lab**. Name the lab and add a machine. Choose Windows, Ubuntu, Debian or Rocky, pick an installation source in **Settings & order**, then add ordered steps in **Scripts**. Use **Starts after** for dependencies. **Save lab** stores the definition. **Save & set up** also opens local setup. Matching ISO machines can share the installer, location and edition. Logins and password prompts stay separate. Check the summary and approve **Deploy lab** to start the jobs.

For an existing VM, choose how to use it. **VM blueprint** seeds a fresh guest's definition from the recorded installation choices and setup tasks when the identity matches a Proxmate build. Other guests supply the hardware Proxmate can identify. Changes made inside the source guest since installation are outside the blueprint.

**Existing VM** adds a guest task list to the lab. For example, a lab can create an Ubuntu server and then run a selected script on an existing Windows management VM. At deployment, select the running target and review its node, VM ID, login and tasks. Proxmate uses the VM's saved login or asks for one when missing. Running tasks on existing guests requires explicit confirmation.

Add a **Saved build** to reuse its reviewed settings and frozen steps. Use **Edit a copy** on a saved pack to change the machine roles, dependencies or steps while keeping the original available.

Choose **Download ZIP** to share the saved lab. Each pack includes a readable `lab.yaml` with machine definitions, dependencies and ordered tasks. Custom Ansible, PowerShell and shell scripts travel inside the pack. ZIP import and export from a guided build review or job log are also available.

On another dashboard, import the pack, inspect the scripts, choose local media or templates and select guest logins for that destination. Review the destination names, VM IDs and software together before you deploy. Open the lab run to follow each machine. Saved imports can be downloaded again or reviewed for another deployment. The [lab pack specification and example](static/lab-packs.md) cover the file format, supported guest tasks and execution rules.

**Set up lab → Lab network** keeps your current bridges and DHCP by default. Choose a dedicated bridge to put new guests together. Fresh Windows ISO and Ubuntu cloud builds also support fixed addresses and a new private Proxmox SDN network. Check the suggested range against DHCP and reserve the addresses. The private option needs one Proxmox node, verified SSH and SDN locking. A single-member cluster must have quorum. Approving the change reloads networking on the node. Add the displayed route on the Proxmate host or router yourself. Optional outbound NAT can reach other LANs. Ubuntu cloud needs outbound access and DNS. [Network choices and cleanup](static/lab-packs.md#local-network-settings)

**Network map** groups QEMU adapters by node, bridge and VLAN. Filter by machine name, tag, IP or MAC, isolate possible conflicts and open the machine’s Network tab. **Health** shows capacity, backups, detached disks, older snapshots, guest-agent issues, recent failed jobs and lab timers. Each finding links to the relevant screen. These on-demand checks use Proxmox and dashboard records. They do not attempt guest authentication or change machines. [Reading the reports](static/help.html#network-and-health)

Open a recent lab from **Home** or **Labs → Deployments → View deployment**. Bookmark the deployment to return to its live machine list. Select a name for details, open the desktop, SSH terminal or console, or visit a checked web service. For a private website, use the address from inside the lab. Choose **Test my lab…** to check the guest experience, including client access to services where available. The Small business walkthrough lets you try a real Finance sign-in separately.

If a build stalls, keep the working VMs. Review **Retry failed steps…** or **Retry guest setup…** when offered. After the repair, review **Continue remaining machines…**. To stop or remove failed builds instead, open **Stop or clean up this deployment**. [Partial deployment recovery](static/lab-packs.md#resume-a-partial-deployment)

Under **Labs → Deployments → View deployment**, choose **Check machines** to see which roles still match the current VMs. A matched guest shows its power state, any current saved login verification and a console link when running. The read-only cleanup preview flags stopped lab builds for manual review. It protects existing guests, reused VM IDs, templates and credentials. Nothing is removed.

For successful deployments with created VMs, choose **Start lab…**, **Restart…** or **Shut down lab…**. Review the exact machines, confirm and follow the job in **Activity**. Startup follows prerequisite order. Shutdown reverses it and allows 120 seconds per VM without forcing a stop. Restart cycles only VMs that were running. Existing machines used for scripts stay untouched. Each VM must reach its power state before the next change. Check guest services separately. An error stops the remaining work. [Lab power and retry behavior](static/lab-packs.md#start-or-shut-down-a-deployment)

Choose **Manage lab…** to save a whole-lab checkpoint, restore it while stopped, clone the saved setup with new names or rebuild using the original names. Checkpoints use a graceful shutdown and capture disk and configuration state sequentially. **Reset lab…** discards changes since the checkpoint, shuts down in reverse order, restores the complete set and starts every restored guest in dependency order. Confirm the exact lab name. **Restore offline…** requires stopped VMs and leaves them off. Verify guest logins and rerun checks after either restore. Fresh setup copies no disks or previously entered secrets. **Set timer…** defaults to shutdown. Expiry and immediate removal permanently delete reviewed VMs and require an explicit acknowledgement and the lab name. Existing script targets, credentials, backups and the lab definition stay intact. [Lab maintenance guide](static/help.html#maintain-lab)

### Check capacity and VM backups

**Inventory** shows CPU and RAM use and the fullest available VM storage. Expand **Capacity** for per-node uptime and storage details. Shared stores may appear more than once. Search by name, node, ID or Proxmox tag. Sort running guests by CPU, RAM or uptime. The **Containers** tab shows read-only LXC resource use.

Choose **Check backups** to scan visible storage on demand. Filter for VMs with no archive, backups older than seven days or unknown results. Health’s **View backups** opens these results without another scan. If a store is offline, **Show unknown VMs** lists inconclusive results. The VM’s Backups tab identifies skipped stores alongside visible archives. Archives match by VM ID, which can be reused. Verify the archive and test recovery before relying on it.

Choose **Select visible** or individual VMs. Filters keep earlier selections and show a hidden count. Choose **Back up…**, then **Review backups** to check the destination, free space and exact machines. Confirm and choose **Queue backups**. Follow each result in **Activity**, then check backups again. A VM archive is separate from a [dashboard backup](docs/dashboard-backups.md).

### Find a job

In **Activity**, search by machine, node, VM ID, operation or job ID. Choose **Older** or **Newer** to page through matching jobs. **In progress** counts queued, running and waiting jobs across the entire dashboard, even when you are searching. **Needs attention** includes failed, interrupted and blocked jobs. For a blocked role, open **Deployment** and inspect the prerequisite’s log. Local history remains available if the hypervisor cannot return inventory.

### Saved builds and recovery

Choose **Save this build** at the review step to give a Windows, Ubuntu, Debian or Rocky configuration a name. Find it under **Create machine → Saved builds → Use build**. In **Activity**, a guided build's job log also offers **Create another like this** and **Save this build** when its settings are available. Enter a new machine name and any required guest password. Review the newly allocated VM ID, installation source, current library tasks and inputs before creating it. Removing a saved build only removes that shortcut.

If guest software fails during a build or an Operations run, open its job in **Activity** and choose **Review remaining tasks** beside the affected VM. The review shows the saved login, the original task versions and inputs, and any snapshot or template preparation the run will perform. Inspect a task marked as already started before approving it again, especially after a timeout. Each recovery gets its own job linked to the earlier run. Recovery requires a recorded task checkpoint and the original VM and disks. Installation and template-generalization failures still need inspection.

**Credentials → Defaults for new machines** pins one optional login per platform. Choose an existing local Administrator credential for Windows or an SSH private-key credential for Linux. Create machine, template clones, saved builds and lab deployments preselect compatible defaults. Choose a separate login in an individual build or clear the platform default to return to a separate login per build. Changes apply to future builds. Editing a shared credential in the library updates the login Proxmate uses for every linked machine. Guest passwords and authorized keys must be rotated inside those machines separately.

### Watch startup or open the VM console

Choose **Inventory → Connect → Open console in browser** to see the graphical VM display, even during startup, before networking works or when the guest agent is down. From a running guided build or lab role choose **Watch installation**. The tab waits for the build’s identity record and opens in view-only mode. Choose **Take control** for keyboard and mouse input. **Send keys** includes Esc, F2, F12 and Ctrl+Alt+Del. Disconnecting leaves the VM running.

This uses the local [noVNC](https://novnc.com/) client (source and licenses at `/static/editor-assets/novnc/`) and the dashboard’s authenticated connection to Proxmox. It needs a graphical display, VM.Console permission and trusted management TLS or a pinned SSH login that can read the node certificate. The console does not need guacd or a guest login to show the screen. The guest OS can still require sign-in. Each tab counts toward the four-session limit and expires after 20 minutes without input. With HTTP, use a trusted private network. Use HTTPS to protect keyboard input and screen data in transit.

### Open a desktop or terminal in a tab

From **Inventory**, choose **Connect** on a running VM, then **Open desktop in browser** (Windows) or **Open SSH terminal** (Linux). HTTP works on a trusted home network. Use HTTPS to encrypt sign-in details and session traffic between the browser and Proxmate. Check the machine name, then sign in with a guest account such as `ACME\username` or select **Use verified login** for that machine. A saved private key stays on the server side. For key-only Linux guests, choose a verified SSH key login.

The Windows sign-in tab checks the RDP listener and certificate in the background. Proxmate can reuse that result once within 15 seconds for the same dashboard login, server, VM and address. **Connect** still checks the running VM, current address and chosen login. The gateway verifies the certificate when it connects. No guest login starts until you choose **Connect**.

Each tab has a text clipboard, full screen and **Disconnect**. Windows also has **Ctrl+Alt+Del**. Disconnect leaves a Windows login available for reconnection. Sign out inside Windows to end it. Proxmate allows four simultaneous browser sessions across the dashboard. They expire after 20 minutes without input, on dashboard logout or when switching servers.

For HTTPS access from other devices, put the dashboard behind a TLS reverse proxy that preserves the external Host header. Set `COOKIE_SECURE=true` in the dashboard container environment so Proxmate expects HTTPS origins and issues secure cookies. Keep the HTTP backend port private to the proxy.

The source Compose stack starts the Apache Guacamole gateway (`guacd`) automatically. In a release installation, enable the optional gateway from the installation directory with `docker compose --profile remote up -d guacd`. The image must be available locally or downloadable. Keep port 4822 private to the dashboard Docker network. The gateway needs network access to the guest. Proxmate checks the VM identity, guest-agent address and RDP certificate or SSH host key through verified Proxmox HTTPS or pinned Proxmox SSH. Windows needs Remote Desktop with NLA enabled and Linux needs SSH.

If the guest agent is unavailable, choose **Open console in browser**. **Open Proxmox console** remains available as a fallback. For a local client choose **Download RDP file** or **Copy SSH command**. Successful guided builds also offer local shortcuts in the completion notification. To use your own SSH key on a guided Ubuntu, Debian or Rocky VM, paste your workstation’s **public** key in Machine details during provisioning. Proxmate installs a separate automation key.

### Rocky Linux 10

In **Create machine**, choose **Rocky Linux** for a working VM or a reusable template. Proxmate discovers Rocky 10 x86_64 DVD, Minimal and Boot ISOs and checks the node's CPU. Boot installs from the matching online Rocky BaseOS and AppStream repositories. Minimal uses its local packages and supplements them from those repositories for guest tools. Both need guest DNS and HTTPS access to Rocky’s mirror list and its regional mirrors during installation. Enter a name, add optional SSH keys or password sign-in, and choose packages or scripts. Rocky starts with SELinux enforcing and SSH allowed through firewalld. Download the reusable Kickstart file from the ISO job. For another machine, choose the prepared template and review a full copy with its selected guest login. Run later scripts under **Inventory**.

To repeat the four-guest acceptance test on a lab node, use the command in the Debian section with the exact Rocky ISO ID and append `--os rocky`.

### Debian 13

In **Create machine**, choose **Debian** under **Virtual machine** or **Reusable template**. Proxmate selects the newest discovered Debian 13 amd64 DVD-1 or netinst ISO. Enter a name, optionally add your GitHub username, public key or working-VM password, and select APT packages or library tasks. The installer verifies the new system disk's serial before partitioning. The guest needs DHCP and access to Debian package repositories.

Open the finished job to download its reusable preseed. A prepared Debian template appears in Create. Each full clone gets its own hostname, OS machine ID and SSH host keys. Use **Inventory** to run additional scripts with the saved login.

To exercise the complete workflow on a lab node, run the opt-in test from PowerShell. It creates one working VM, one template and two full clones, tests password and key sign-in, and runs a parameterized Ansible task through Operations. It retains all four machines and reports their dashboard job IDs.

~~~powershell
$source = Read-Host 'Debian ISO ID from the dashboard'
Get-Content -Raw tests/live_debian_build.py | docker compose exec -T proxmate python -u - --node nuc --source $source
~~~

Append `--templates-only` to repeat the template and two-clone checks when the ordinary VM build has already passed.

### Ubuntu Server LTS ISO

Choose **Create machine → Virtual machine → Ubuntu** for a working VM, or **Create machine → Reusable template → Ubuntu**. Proxmate discovers Ubuntu Server 22.04, 24.04 and 26.04 LTS amd64 live-server ISOs on the selected node and in the local library, newest point release first. Select the ISO and choose Standard or Minimized. The ISO determines the release and templates preserve it when cloned. **Install from** also offers the official cloud image. Verify the Proxmox SSH connection under **Server** to make the ISO available for inspection. ISO builds use Proxmox's default firmware (SeaBIOS), machine type and display. They default to DHCP, 2 vCPUs, 4 GiB RAM and a 32 GiB system disk.

Enter a GitHub username to import that account's public SSH keys, paste one public key, or leave both fields empty for dashboard-managed access. Check the key fingerprints under **Installation details** in the review. The installer uses Ubuntu's virtual kernel, enables key-only OpenSSH and installs Python and the QEMU Guest Agent. The verified Proxmate SSH login makes the machine available to Operations.

For a working Ubuntu VM or template clone, tick **Allow password sign-in** under **Machine details**. After setup, use the Ubuntu account and password on the Proxmox console or at the SSH prompt. Proxmate continues to use its automation key. Set a password when building or cloning the VM that will use it.

Under **Software**, choose common Ubuntu packages, enter additional APT package names, or select Linux scripts from the library. The firewall and updates start with Ubuntu defaults. You can enable UFW with TCP 22 allowed, disable UFW, or choose automatic security updates or manual updates after installation. The review asks for separate confirmation before disabling the firewall or selecting manual updates.

Follow install and SSH verification in the job log. Use **Open console** for Subiquity progress or **Download Ubuntu autoinstall YAML** for a reusable copy of the installer configuration. The copy has an empty key list and a placeholder for the system disk serial. Check the disk path in both the early validation command and the storage layout when adapting the YAML.

A template runs its selected software, clears the build's SSH keys and guest identity, and shuts down with a Proxmox cloud-init drive. Select **Clone** under **Create machine → Available templates**, or choose **Ubuntu template** under **Install from**. Choose a full copy or a linked copy. Clones keep the template's boot firmware. Copies of older UEFI templates with the default display use VirtIO-GPU for a readable console. On the first boot Proxmate verifies the new hostname and SSH login before applying selected software.

To repeat the Ubuntu acceptance test, use the PowerShell command in the Debian section above. Replace `--source` with the exact Ubuntu ISO ID and append `--os ubuntu --ubuntu-series <series>`, where `<series>` is `22.04`, `24.04` or `26.04`. The test creates a Standard VM, a Minimized template and two full clones. It checks the installed release and edition, SSH access, guest agent, package installation and a targeted Ansible run.

After connecting, **Inventory** lists the discovered VMs across the cluster. Search by name, node or VM ID, or filter by power state. While the inventory is open, Proxmate refreshes cluster resources about once a minute. **Create machine** offers Windows Server, Ubuntu, Debian and Rocky Linux wizards for working VMs and reusable templates. On a multi-node cluster, the wizard prefers the node reached through the verified SSH connection.

1. Choose **Virtual machine** or **Reusable template**, then enter the name and quantity. When cloning a Windows machine, choose a stopped, Sysprep-generalized Windows Server template with the QEMU guest agent installed. Set the new Administrator password. The **Clone** action under **Create machine → Available templates** also opens this wizard for Windows guests. A full copy is independent. A linked copy uses its template’s base disks. Proxmate applies the chosen name inside Windows on first boot.
2. For a fresh Windows installation, pick an ISO and a named edition. **Browse all media** includes unusually named images. Proxmate inspects the actual WIM or ESD for editions. Ubuntu uses an official cloud image and a generated SSH login key saved in the credential manager.
3. Under **Data disks**, add up to three new Windows volumes. Choose a size, label and drive letter. **Automatic** assigns a free letter. ISO builds reserve D:, E: and F: for the installer, setup and driver DVDs. The first selectable data-disk letter is G:. Template clones offer D: through Z: and check the guest for optical-drive conflicts before preparing disks. Once WinRM is verified, Proxmate matches each newly allocated disk by serial and size before preparing it as NTFS. An occupied letter, existing partition or ambiguous disk stops the job.
4. Choose **Review now** for a plain VM or **Software & scripts** for settings, packages, server features and ordered scripts. **Customisations** includes Remote Desktop, OpenSSH and desktop preferences. **Select all** selects the compatible settings in that group. Expand **Updates, security and console sign-in** for its own **Select all** and **Clear** buttons. Switch between categories to choose packages, server features and scripts. Leave the boxes clear for the image’s defaults. Common programs include Chocolatey automatically. For other packages, tick **Set up Chocolatey**, then enter their IDs. **Browse Chocolatey packages** opens the catalogue in a new tab. In **Script library**, choose **Add input** under **Ansible inputs**. For example, enter `share_name` as the variable name, `Share name` as the display label, and `Lab` as the optional default. Refer to the value as `{{ proxmate_inputs.share_name }}` in the YAML. Review freezes the script and inputs for this run.
5. Open the job log for progress, the console link and answer-file downloads. **Download reusable answer file** provides a ZIP containing the XML with password and key placeholders, the companion bootstrap script when present and a build manifest. **Download original with credentials** exports the exact generated files, including the setup password. The archive survives later build failures. Builds that predate this feature have no archived files.

Choose **Review build** to check the planned machines. The earlier step names return you directly to those settings. Editing requires a fresh review. You can retry an unsuccessful review with your selections still filled in. A review creates no VMs. After **Create machine**, the dashboard shows notifications when work queues, starts, finishes or fails. You can switch pages while it runs. **View log** opens the details for an individual build.

Windows remote management is configured without an interactive or automatic login. During setup the helper configures HTTPS WinRM first, independently of the guest-agent installer. A protected SYSTEM task retries at startup and at one-minute intervals (up to 60 attempts); MSI installation waits until Windows Setup finishes. Working WinRM certificates are reused across retries. Proxmate still waits for guest-agent discovery of the IP/public certificate and a successful authenticated Ansible check before applying software or declaring the build ready. Local diagnostics are in `C:\ProgramData\Proxmate\bootstrap.log` and `guest-agent-install.log`, restricted to administrators and SYSTEM. Existing installations need an explicit repair or rebuild to receive a changed helper.

For non-evaluation Windows Server 2019, 2022 and 2025 Standard/Datacenter, the simple wizard selects a [public Microsoft KMS client setup key](https://learn.microsoft.com/en-us/windows-server/get-started/kms-client-activation-keys) from the ISO's build and edition metadata. It is added only to the Windows Setup pass to avoid the initial key prompt. It is not a licence or retail activation key: activation requires your organisation's KMS or another appropriate licensed activation method. Evaluation and unknown editions receive no guessed key. This applies to newly generated answer media; an installation already at the key prompt needs manual input.

The Windows path discovers a VirtIO guest-tools ISO already on Proxmox; it never downloads or executes unreviewed host tools. If guest tools are missing, add a current VirtIO ISO once. ISO inspection and Ubuntu image preparation require the verified SSH connection on **Server**. When starting a newly created Windows VM with answer media, Proxmate sends space keys during the first 20 seconds to catch the DVD boot prompt. It checks the new VM identity and attached answer media before sending input, and gives the disk boot priority for installation reboots. Slow boots or console-permission failures can still require manual input: press Enter for Boot Manager, select the Windows DVD, then immediately press a key. The job waits for installation/readiness for up to an hour and logs progress about once a minute. Guest setup waits release the worker between checks. Other machines can build or run jobs during installation. Removing or replacing the new VM ends its setup wait with a failure. Internet/package repositories and DHCP must be working inside the guest. Ubuntu uses generated NoCloud ISO media in existing ISO storage rather than modifying the host's storage configuration.

Choosing **template** runs the selected software first, generalizes the new guest, shuts it down and converts it. Windows uses Sysprep, removes generated answer media and its saved WinRM certificate, and schedules a fresh certificate on clone startup. Ubuntu cleans cloud-init/machine identity and SSH host keys and replaces setup media with a normal Proxmox cloud-init drive. The guided Windows clone workflow supplies a new name and password and verifies a clone-specific marker before running software. OOBE or licensing can still require console interaction. Failures retain the VM for inspection and prevent automatic conversion. A Windows Server ISO install has completed in the lab. Full Sysprep and clone validation on disposable guests remains open. See the [Windows acceptance checklist](docs/windows-workflows.md#disposable-guest-acceptance).

Use **Refresh connection** (the circular arrow beside **Manage** on a VM row) or the same action in a failed script job to discover its current guest-agent addresses. Choose **Test and save** to verify the login at the selected address, then start a new run for the affected VM.

For Windows VMs prepared by Proxmate, **Test and save** can verify a changed WinRM certificate through Proxmox and save it after the login succeeds. This uses the guest agent and either verified Proxmox HTTPS or the server’s saved SSH fingerprint. When a VM ID is reused, the dialog suggests the login recorded for the current Windows build if available. If Proxmate cannot identify the login, choose one for the current VM. Custom Windows listeners can use an issuing CA in **Manual settings**.

In **Inventory**, select one or more VMs and choose **Run script**, **Power on** or **Graceful shutdown**. For a script run, choose a compatible library script or paste a **One-off script**. Library shortcuts preselect the script. The runner shows declared Ansible inputs and their defaults. Pasted Ansible task lists can reference `{{ proxmate_inputs.name }}` to prompt for a value. Pasted PowerShell and Linux shell scripts use the same syntax checks as the library. One-off source is kept with the reviewed run and job history. Each VM uses its own saved login. For machines missing a connection, choose a compatible credential or enter a new login. A successful review saves the discovered connections for those machines. Check the targets, credentials and inputs before starting the job.

For Windows, open the machine and choose **Check WinRM setup** to inspect its service and listener. Review the management client IP or subnet before enabling HTTPS on port 5986. If the guest agent is unavailable, the same dialog provides elevated console commands. After setup, test the guest login. The inventory shows the time of the last successful Windows login recorded for that VM ID. Existing Linux guests need SSH enabled. Without an agent or with ambiguous addresses/untrusted certificates, use the machine’s **Guest connection** or **Manual settings**; certificate verification is never disabled automatically.

### Open a machine

Choose **Troubleshoot** for local checks of power, locks, adapters, guest agent, addresses, saved login verification and reported filesystem usage. **Test connection** checks the selected guest’s RDP or SSH port from Proxmate without logging in. The Windows check reads policy, service status and port through the guest agent. Use the suggested links to investigate. Failed jobs in **Activity** include a short explanation and a next step. These checks use local rules and do not send logs to an AI service or make repairs.

Select a machine name to see its resources, guest addresses and interfaces, latest visible backup for that VM ID, and recent matching jobs. **Open console** opens the selected guest on your Proxmox server. Use **Copy IP** or open a job to read its log.

On a running guest with the QEMU Guest Agent, choose **Connect this machine**. Pick an address if several are reported, then select a saved login or enter a new one. **Test and save** checks SSH on Linux or HTTPS WinRM on Windows. A successful test saves the login and shows when this machine’s current connection was verified. Failed tests leave the saved connection intact. **Manual settings** supports custom ports, SSH fingerprints and WinRM certificate trust. **Retest login** checks the saved settings after a change.

## Advanced provisioning

For other distributions and specialist settings, open **More tools → Cluster overview**. Choose **Build a machine** for the detailed wizard or **Manage** beside a VM for its power, connection, snapshot, backup and template actions.

Choose **Build a machine** and follow Source, Guest settings, Hardware & network, then Review. Planning has no infrastructure side effects. Creation requires confirmation and refuses existing VM IDs.

The wizard supports LAN HTTP access and does not depend on `crypto.randomUUID`. After upgrading, reload existing browser tabs; if an old `crypto.randomUUID is not a function` error persists, force-refresh to replace the cached script.

- **Windows ISO:** choose local media or an existing Proxmox ISO. Select edition image index, display language, region, keyboard, timezone, computer name, optional administrator password and RDP. Autounattend media configures the new GPT disk, UEFI/TPM and optional RDP with NLA. Confirm the edition index with DISM; the display language must exist in the ISO. Automatic first-boot input is best effort; setup may still require a DVD boot key, activation or account prompts. Preparation success does not prove Windows installation completed.
- **Linux cloud images:** Ubuntu 22.04/24.04/26.04, Fedora Cloud 44 and Rocky Linux 9.8. Downloads use official sources and published SHA256 checksums. Select login user/public SSH key, hardware, DHCP or static IPv4, gateway and DNS. Choose a VM or template. Profiles are x86-64; release URLs can eventually expire.
- **Linux ISO:** prepare an installer VM and finish the distribution's installer in the Proxmox console. Arbitrary Linux ISOs do not receive an unattended answer file.
- **Recipes:** save the reviewed build configuration and an ordered list of guest tasks. VM ID and Windows setup password are omitted. A credential reference suggests the later guest login. Choose Build to reopen the wizard, finish installation, configure the guest connection, then Apply tasks. Recipe tasks do not run automatically while an OS is installing.
- **Templates:** generalize, shut down, remove setup secrets, then convert. Windows requires Sysprep /generalize /oobe /shutdown. Finish setup detaches and deletes only that VM's Proxmate-generated answer ISO. Remove cached Windows answer files and rotate the setup password before sharing a template. Proxmate cannot verify generalization.
- **Clones:** full-clone an existing template to a fresh ID. Cloud-init user/key options apply only to compatible templates. New machines remain stopped unless explicitly selected to start.

The advanced wizard’s raw XML download and the job’s original-file download contain any supplied administrator password. Generated media and Windows caches can also contain it. The preview redacts the password and new queue payloads are encrypted. Never attach answer media to existing machines. The original ISO library is mounted read-only; uploads refuse existing filenames.

## Guest tasks and credentials

In **Script library** with the **Built-in** filter, choose **Set up a Windows domain controller**. Select one standalone Windows Server with Desktop Experience and use its built-in Administrator login. Enter the DNS name of the new forest (for example, `lab.example.test`) and a separate Directory Services Restore Mode password of 12–128 characters that meets Windows password policy. Give the server a stable IP address or DHCP reservation before promotion.

The script installs Active Directory Domain Services and DNS, restarts the server as needed, checks the local forest and SYSVOL/NETLOGON shares, and places **Group Policy Management** and **Active Directory Users and Computers** on the public desktop. Re-running on a controller for the same forest checks the installation and repairs the shortcuts while preserving its recovery password. You can also select the script under **Create machine → Windows Server → Software & scripts → Scripts** for a single working VM. Saved builds ask for a fresh recovery password. [Microsoft’s guide to installing Active Directory Domain Services](https://learn.microsoft.com/en-us/windows-server/identity/ad-ds/deploy/install-active-directory-domain-services--level-100-)

1. Add a named credential in **Credentials**. Windows supports username/password; Linux supports a password or unencrypted PEM/OpenSSH private key, plus an optional sudo password. A WinRM issuing CA certificate can be saved with a Windows credential.
2. Choose a VM's **Connection** and enter its guest address, platform, port and credential. Windows uses HTTPS WinRM (5986), NTLM and certificate verification by default. Linux uses SSH (22) with a mandatory independently verified SHA256 host fingerprint. Linux tasks use sudo by default and require Python. WinRM/SSH must already be configured.
3. Run **Guest readiness** to check power, guest-agent information, the configured TCP endpoint, authentication and Ansible runtime. No subnet scan is performed. An unavailable guest agent is reported separately. The reviewed plan shows the configured address and credential name. Guest-agent IP mismatches abort execution when addresses are available; guest endpoints resolving to Proxmox or loopback/link-local addresses are rejected. Without a guest agent, the address remains operator-supplied: verify it belongs to the selected VM.
4. In **Task library**, select tasks, enter package/service parameters, arrange their order and select VMs/groups. Optionally take a pre-task snapshot. Review the exact resolved targets, then run.

Built-ins cover Chocolatey installation/packages, RDP with NLA, separate Windows firewall disabling/enabling, Windows security/critical updates, Linux packages/updates and Windows/Linux services. Firewall disabling is never bundled with RDP. Updates do not automatically reboot. Chocolatey can require .NET 4.8 and Internet/package-repository access inside the guest.

Open **Script library** to start from Windows or Linux Ansible and PowerShell examples, or a Linux shell example. **Save a copy** opens an editable copy. In a build or lab, choose **Add script → Edit a copy** to adapt a starter or saved script in place. Choose **New script** to write Ansible for that guest platform. **Add detected inputs** creates editable fields from named `proxmate_inputs` references. **Save & add** saves a reusable script and adds it to the current machine. Script inputs are public configuration. Keep credentials out of these fields and the source. The editor supports highlighting, line numbers, find and replace, indentation and undo. Use **Check syntax** (Ctrl/Cmd+Enter) while editing or **Save script** (Ctrl/Cmd+S) to check and save. Diagnostics include a line and column when the parser can locate the error.

In **Ansible inputs**, choose **Text**, **Dropdown**, **Yes / no**, or **Free drive letter**. Enter the allowed dropdown values separated by commas. A yes/no input becomes a boolean in the playbook. The built-in Windows and Linux service tasks use a dropdown for their action. Operations disables letters used by any selected Windows VM. During creation the picker shows known setup and disk reservations, and the worker checks the running guest immediately before executing the script.

Proxmate checks Ansible YAML and supported guest modules, uses the PowerShell language parser, and checks POSIX shell syntax with `sh -n`. Runtime dependencies and guest permissions are checked during the actual run. Linux PowerShell scripts require `pwsh` on the target. Docker builds and serves the editor assets locally. For a source checkout, run `npm ci` and `npm run build:editor` to build the same assets.

Save custom PowerShell/shell scripts or YAML lists of Ansible guest tasks. Custom Ansible accepts one supported fully qualified guest module per task and an optional name; play-level hosts, delegation, connection overrides, includes and loops are rejected. Example:

```yaml
- name: Install curl
  ansible.builtin.package:
    name: curl
    state: present
```

Supported modules are listed in guest_tasks.py under validate_script. This is trusted administrator code, not a sandbox. Scripts and templating are powerful operations. Use the advanced **Ansible** page for complete playbooks/custom inventory. Targeting the hypervisor there requires a separate checkbox and does not use saved guest credentials.

Guest logs include task names and per-VM results. Arbitrary module output is withheld and no_log is applied to protect secrets. Failure stops remaining tasks on that VM; other reviewed VMs still receive their own results. No automatic retry/rollback occurs. Timeouts can leave remote work running: inspect before retrying.

Credential values are encrypted and write-only through the API. Blank secret fields on edit retain existing values. Rotation invalidates plans/schedules using the old revision; create a fresh reviewed plan. References prevent deleting credentials used by connections, groups, recipes or schedules.

## VM controls, snapshots and schedules

Select the VM name in **Inventory**. **Overview** shows the guest agent, addresses, login status and recent jobs. Choose **Restart** for a graceful reboot or **Shut down** for a graceful shutdown. Both use a 120 second timeout. Confirmed force-stop remains under **Manage → Advanced controls**. LXC guests are read-only.

- **Performance** shows averaged CPU, memory, disk and network measurements over an hour, day, week, month or year. Use the shared slider to compare readings. A gap means the reading is unavailable.
- **Hardware** edits the VM label, tags, notes, start with host, boot order and CD/DVD media. Changing the label does not change the guest hostname. Shut down to resize CPU and RAM (one socket) or add a blank disk. Expand an existing disk by choosing its final size in GiB. Complete partitioning and filesystem changes inside the guest.
- **Network** changes an adapter’s bridge, VLAN tag or cable state. Keep a console tab open in case network access drops. Guest IP configuration is separate.
- **Snapshots** shows the recovery timeline. For a lab checkpoint choose **Manage lab…** to work with the complete set. Removing one member snapshot retires that checkpoint. Removing a created VM also retires its pending expiries, lab timers and whole-lab checkpoints. Name and describe a snapshot and optionally set expiry. Choose **Keep snapshot** to cancel a pending expiry or review all timers under **More tools → Schedules → One-time actions**. **Backups** shows archives by VM ID and offers restoration into a separate VM.
- **Hardware → Remove this VM** requires a stopped, unprotected VM, review of disks and snapshots, a risk acknowledgement and the displayed confirmation phrase. Deletion permanently removes the VM and its owned volumes. It retains backups, saved logins and job history.

Snapshots require storage support. A failed pre-task snapshot prevents that VM’s tasks. Snapshots are kept by default. Optional expiry is a single scheduled deletion of the matching snapshot. If the machine changes identity, the snapshot is replaced, protection is enabled or the 15-minute execution window passes, check Activity and the timer before reviewing again. Snapshot restore requires a stopped VM and separate confirmation because it replaces current state. RAM snapshots can start the VM automatically. Backups use snapshot-mode vzdump with Zstandard. Use **Backup recovery** for archive restoration, isolated restore checks and reviewed retention.

Groups save explicit members and an optional credential override for runs selected through the group. Plans freeze exact targets, script versions and connection settings. Later edits cannot expand a plan; VM identity/disk changes invalidate execution.

From a reviewed task, backup, start, shutdown or readiness plan choose **Save as schedule**. Schedules default disabled. Set an interval of at least 15 minutes, a same-day UTC window, then explicitly enable. First run is at least one interval later, aligned to the next open window. Daylight-saving changes do not affect UTC schedules.

Schedules use the serialized job queue. Late/missed occurrences are skipped, including after restart. Runs do not overlap their own previous active occurrence. Schedules link to the latest per-VM job report; no external notifications are sent. The window is checked when queuing and before starting each VM; a late target is reported as skipped/failed without changes. An operation already running may finish after the window closes. To refresh targets/tasks/credentials, disable the old schedule and create a newly reviewed one.

## First-boot bootstrap

In the provisioning wizard, explicitly enable **Guest bootstrap** in Hardware & network. Preparation and authenticated readiness are separate outcomes.

- Linux cloud images use cloud-init **vendor data**, preserving generated users, SSH keys and networking. Choose an existing snippets-enabled storage whose snippets directory is available. The guest installs qemu-guest-agent, OpenSSH, Python and sudo, then writes a completion marker. The snippet remains referenced by templates/clones; do not remove it while needed. Proxmate does not enable storage content types automatically.
- Windows runs a helper from generated answer media during specialize. Select a trusted VirtIO ISO containing the x64 guest-agent MSI and matching signed vioserial driver for Windows 10/11 or Server 2019/2022/2025. The helper configures HTTPS WinRM first and retries guest-tool installation independently. New build plans pin the MSI SHA-256 from the selected ISO and recheck it before creation and inside the guest. An unsigned community MSI requires that matching pin; invalid signatures and changed bytes are rejected. Windows still enforces driver signatures. HTTP WinRM listeners and Basic/unencrypted authentication are disabled. The firewall rule permits only the chosen management client IP/CIDR. Use the actual LAN source address/subnet, not an unrelated Docker container subnet.
- Optional authentication verification requires VM purpose, Start enabled and a saved credential matching the installed login. After the completion marker appears, Proxmate retrieves the public SSH host key or public Windows TLS certificate through the authenticated Proxmox guest-agent API, checks the guest IP, and tests SSH/WinRM with verification enabled. Success saves the VM connection. Windows certificate trust is stored per connection, not overwritten for other VMs sharing a credential.

The worker saves a checkpoint after VM creation. While verification is pending, the job shows **waiting**. Work on the same VM and jobs with unspecified targets stay queued. After a service restart, Proxmate resumes the readiness check with its original deadline, VM identity and login revision. Package repositories, drivers, networking and account setup must work. Windows OOBE/licensing prompts may still require the console. Failed VMs remain for inspection. Windows certificates include the current computer name/IPv4 addresses and expire after one year; refresh bootstrap and connection trust after relevant identity/address changes.

For interactive Linux ISOs, use **Task library > Guest bootstrap helper** after installation. Downloading never executes it. Inspect the script and run elevated only inside the intended guest. The Windows helper also exports its public certificate to `C:\ProgramData\Proxmate\winrm.pem`, which can be entered in Connection settings. Downloaded answer XML alone does not include the helper: use the generated answer ISO flow or provide its matching script alongside it.

The guided Windows template workflow generalizes the guest, clears the cached source answers and bootstrap certificate, and points Windows Setup at the next clone’s DVD. The guided clone wizard supplies first-boot media and provisions a new guest certificate. The [Windows workflow guide](docs/windows-workflows.md) includes the live template-and-clone test and guidance for older templates. For manually cloned guests, run the standalone helper after configuring the guest’s name and network, then test the login.

## Backup recovery and retention

Open **Backup recovery**, choose an archive and supply a new VM ID/storage. Review and execution both reject occupied IDs. Restores request unique identities, no overwrite, no immediate start and disabled onboot. By default, all restored NICs are disconnected before any test boot. Original networking can be retained only with test boot off; inspect it before starting that restored VM yourself.

Optional boot checks start the disconnected copy, wait for guest-agent OS information, gracefully shut it down and retain it. No force-stop or automatic VM deletion occurs. A failed shutdown can leave a disconnected test VM running; inspect its report. Passthrough devices, host device paths, hooks, custom QEMU arguments and generated answer media are rejected by this workflow.

A successful Proxmox restore task proves restoration completed. A boot check additionally proves guest-agent OS responsiveness. Neither validates application/data consistency; test application recovery separately.

**Scheduled restore checks** select the newest backup for one source VM/storage and an unused ID in a reserved range. Policies default disabled and skip missed/overlapping occurrences. Every test VM is disconnected and retained. A full range stops further checks rather than deleting or reusing occupied IDs. Inspect and clean up copies through Proxmox.

**Retention review** preserves at least the newest selected count and all protected archives, proposing only archives older than the configured age. Confirmation lists exact archive IDs; metadata, protection and eligibility are checked again before each deletion. The deletion list never expands after review. Saved policies default to preview-only. Recurring deletion needs explicit auto-delete and risk confirmation, scoped to one node/storage/source VM. Archive identity uses Proxmox metadata, not an independent full-file checksum.

## Versioned templates

In **Template versions**, create a family, then build a replacement from a saved recipe into a fresh ID. Provenance records configuration, source image/checksum when available, and task history without setup passwords. Windows ISO provenance identifies selected media; it does not claim a full ISO checksum.

Task definitions are frozen for the reviewed build. They run automatically only after enabled bootstrap authentication verification on a started candidate. Otherwise they remain marked as planned: finish installation, configure its connection and apply tasks separately.

Generalize and shut down, remove setup media/secrets, then **Register version** with a unique label. A stopped VM is converted to a template and onboot disabled. Existing templates can be adopted with unavailable historical provenance clearly labelled. Build provenance follows machine identity, not just a reusable VM ID.

**Test clone** creates a full copy in a fresh ID, disconnects it, boot-checks through the guest agent and shuts it down. **Promote** requires successful evidence tied to unchanged registered configuration. Promotion updates the preferred pointer; previous versions and test clones remain. **Clone preferred** checks registered identity before cloning. Configuration changes require registering/testing a new version.

## Lifecycle API

The authenticated API adds these routes; OpenAPI contains full request schemas:

| Route | Purpose |
| --- | --- |
| `GET /api/lifecycle/state` | Families, versions, provenance, policies and recovery reports |
| `POST /api/lifecycle/plan` | Review restore, retention, version build/register/test/promote/clone |
| `POST /api/lifecycle/run` | Queue the exact reviewed plan once |
| `POST /api/lifecycle/families` | Create a template family |
| `POST /api/lifecycle/policies` | Save disabled-by-default backup policies |
| `POST /api/bootstrap/helper` | Download a guest-side helper without executing it |

Lifecycle plans expire after 30 minutes. Submission requires `plan_id` and `confirmed:true`; deletion/custom scripts also require `risk_confirmed:true`. Repeating the plan ID returns the same job. Disable both management schedules and backup policies before upgrades.

API contracts were checked against the [Proxmox QEMU API source](https://github.com/proxmox/qemu-server/blob/master/src/PVE/API2/Qemu.pm), [guest-agent API source](https://github.com/proxmox/qemu-server/blob/master/src/PVE/API2/Qemu/Agent.pm), and [Microsoft specialize command documentation](https://learn.microsoft.com/en-us/windows-hardware/customize/desktop/unattend/microsoft-windows-deployment-runsynchronous-runsynchronouscommand-path).

## API

- [Windows provisioning guide for AI agents](http://localhost:8088/static/llms.txt) ([repository copy](static/llms.txt))
- Human-readable reference: http://localhost:8088/api/docs
- OpenAPI 3.0 JSON: http://localhost:8088/api/openapi.json
- Read the lightweight inventory with `GET /api/simple/resources` and node details with `GET /api/state`.
- POST an empty object to `/api/simple/topology` for bridge and guest addresses or `/api/simple/maintenance` for the map plus health findings. Both require the selected server header.
- Check visible VM archives with `POST /api/simple/backup-coverage` and an empty JSON object. Use `POST /api/manage/plan` for the backup review and `POST /api/manage/run` for confirmation.
- Discover lab-only steps and readiness checks at `GET /api/simple/labs/features`. Supply public `values` and optional `baseline:true` at deployment review and explicitly confirm any baseline. Review any `network.addresses` and approve fixed addresses with `network_confirmed:true`. Check the deployment’s `network_status`, `readiness` and optional `experience` separately from build status. See the [lab pack specification](static/lab-packs.md) for the review, recheck and reset contracts.
- Review lab power changes with `POST /api/simple/labs/runs/{id}/power/plan` and confirm with `POST /api/simple/labs/runs/{id}/power/run`. See the [agent guide](static/llms.txt) for the server header, request fields and completion checks.
- Job submission: `POST /api/jobs`
- Job history/status/log: `GET /api/jobs` and `GET /api/jobs/{id}`
- Search retained job summaries with `GET /api/activity?q=web01`. Pass `next_before` as `before` for the next page. Check `counts.active` across the entire queue before maintenance.

Send request bodies as JSON objects with `Content-Type: application/json`. A top-level array, scalar or null returns HTTP 400 on endpoints that read a body.

Retrieve the generated bearer token locally (this command prints a secret):

```sh
docker compose exec proxmate cat /data/api-token
```

Use `Authorization: Bearer TOKEN`. Read `GET /api/server` and send its `id` as `X-Proxmate-Server` on POSTs to `/api/jobs`, all `/api/simple/` routes, management routes other than credentials and tasks, and lifecycle plan, run, families and policies. A missing or obsolete ID returns HTTP 409. Reload and review the current server before retrying. This prevents stale tabs and scripts from submitting old VM IDs to a replacement host.

The Server API provides `/api/server/test`, `/api/server/connect` and `/api/server/disconnect`. Include `expected_id` from the GET response (null for initial setup). Connection requests use `url`, `username`, write-only `password`, `verify_tls`, `ssh_user`, `ssh_fingerprint` and optional `replace_confirmed`. Wait for jobs, machine checks and background reviews to finish before changing the server.

Send JSON and optionally an `Idempotency-Key` on submissions. The same key and payload return the original job. A changed payload returns HTTP 409. Use a new key after replacing the server. HTTP 202 acknowledges the submission. Poll the returned URL and check for `succeeded`. Inspect failures and interruptions before retrying. A `blocked` lab role never started because a prerequisite did not succeed.

```sh
curl http://localhost:8088/api/jobs \
  -H "Authorization: Bearer $PROXMATE_TOKEN" \
  -H "X-Proxmate-Server: $PROXMATE_SERVER_ID" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: backup-9002-2026-11-14" \
  -d '{"action":"backup","node":"pve","vmid":9002,"backup_storage":"local"}'
```

Supported legacy/job actions: `provision`, `finish-setup`, `linux-template`, `installer`, `clone`, `start`, `convert-template`, `backup`, `upload-iso`, `ansible`. Hypervisor Ansible requires `host_confirmed: true`. OpenAPI includes example payloads. Browser authentication uses a session cookie plus CSRF token; scripts should use the bearer token.

Additional routes (authenticated; JSON for writes):

| Route | Purpose |
| --- | --- |
| GET /api/catalog | Linux profiles and Windows locale/timezone options |
| POST /api/provision/plan | Pure validation and redacted answer preview |
| POST /api/windows/answer-file | Explicit answer XML download |
| GET/POST /api/manage/{kind} | List/create/update credentials, connections, tasks, groups, recipes or schedules |
| POST /api/manage/{kind}/{id}/delete | Delete unreferenced saved configuration |
| POST /api/manage/plan | Resolve and review exact guest-management targets |
| POST /api/manage/run | Queue a reviewed plan once |
| GET /api/manage/snapshots/{node}/{vmid} | List snapshots |

For example, POST /api/manage/plan with:

```json
{"operation":"shutdown","targets":[{"node":"pve","vmid":201}]}
```

Then POST /api/manage/run with the returned plan ID and confirmed=true. Risky plans also require risk_confirmed=true. Plans expire after 30 minutes. Repeating the plan ID returns the same job; retrying failed work requires a fresh reviewed plan. Saved scripts, groups and connections are frozen; credential rotation invalidates the reviewed revision. Full request schemas are in OpenAPI.

## Persistence and recovery

The `proxmate-data` Docker volume contains jobs, encrypted records, schedules and policies, the session and encryption key, and the API token. Back up the database and encryption key together. Losing the key loses credential access. Run one application process. Disable schedules and backup policies and wait for active work before upgrading. Keep the volume during upgrades.

The worker serializes jobs. After a restart, saved guest-readiness checks can resume and approved lab jobs that never started remain queued subject to their dependencies. Other queued and running work becomes `interrupted`. Proxmate never automatically replays an interrupted mutation. Remote operations may still be running or have created partial VMs. Inspect Proxmox before retrying. A complete dashboard restore interrupts all unfinished work and disconnects the recovered server. Failed resources are retained and there is no VM deletion operation.

New job payloads and management records are encrypted at rest. Historical jobs predating encryption remain in their original format. Encryption does not protect against a compromised administrator or running container. The advanced Ansible page retains output and can expose secrets printed by custom playbooks; guest-library runs suppress output. Protect the volume and back it up before upgrades.

```sh
docker compose logs --tail=100
docker compose ps
docker compose stop
docker compose up -d --build
```

To diagnose a slow review remotely, use the request ID shown with the wizard error. On the Docker host, run the following command and search the output for that ID.

```sh
docker compose logs --since=30m proxmate
```

JSON events show the review stage, elapsed milliseconds, media cache hits and remote block reads. Slow or unsuccessful Proxmox calls report the operation and HTTP status where available. The `plan.ready` event links the request to a plan ID. The `job.queued` event links that plan to a job ID for following VM creation, readiness waits, software and completion. Container diagnostics use operation names, identifiers and timings. Request bodies, credentials, answer files and raw guest or upstream output are excluded.


## Security and scope

Everyone with the dashboard password or API token is an administrator. Do not publish this directly to the Internet. Use an HTTPS reverse proxy for shared access and set `COOKIE_SECURE=true` in the container environment. The initial Compose setup serves HTTP on a trusted LAN. Proxmox API credentials are server-side only; SSH operations pin the host key. The current SSH implementation operates only on the configured host, not arbitrary nodes in a cluster. API-only operations can target other nodes.

## Development checks

```sh
python -m pip install -r requirements.txt pytest
python -m pytest -q
npm ci
npm test
node --check static/app.js
node --check static/wizard.js
node --check static/manage.js
node --check static/lifecycle.js
docker compose build
```

Backend tests cover authentication, secrets, frozen plans, snapshot failures, bulk partial failures, schedules and provisioning. DOM tests cover navigation, task review/submission and recipe password exclusion. They do not contact real guests. The built image can be checked with networking disabled:

```sh
docker run --rm --network none --entrypoint python -v C:/Code/proxmate/tests:/tests:ro proxmate-proxmate /tests/container_check.py
docker run --rm --network none --entrypoint python -v C:/Code/proxmate/tests:/tests:ro proxmate-proxmate /tests/update_playbook_check.py
docker run --rm --network none --entrypoint python -v C:/Code/proxmate/tests:/tests:ro proxmate-proxmate /tests/update_apt_check.py
```

Adjust the bind mount on another machine. The first command checks authentication, static routes and the installed Ansible collections. The update tests exercise controller decisions with synthetic Windows and Linux module replies, then check and upgrade a real local test package in a temporary APT repository and private dpkg root. No guest or external package mirror is contacted. Actual WinRM, SSH and installer execution still need validation on the intended server.

Inspired by [Creating Proxmox Templates with Ansible](https://www.rootisgod.com/2024/Creating-Proxmox-Templates-with-Ansible/). Template creation intentionally refuses VM-ID collisions rather than deleting existing guests.

Official references: [Ansible WinRM](https://docs.ansible.com/projects/ansible/latest/os_guide/windows_winrm.html), [Chocolatey module](https://docs.ansible.com/projects/ansible/latest/collections/chocolatey/chocolatey/win_chocolatey_module.html), [Proxmox guide](https://pve.proxmox.com/pve-docs/pve-admin-guide.pdf).

## License

Proxmate is released under the [MIT License](LICENSE). Bundled third-party software retains its own licenses.
