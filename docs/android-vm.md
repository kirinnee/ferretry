# The Android VM

An Android emulator needs hardware virtualisation (KVM), and the box the daemon runs on has none. So phones run on
**their own EC2 virtual machine** with nested virtualisation switched on. This page is the runbook for that VM: what it
costs, how **you** start it, how to set it up with `scripts/remote/android-vm-bootstrap.sh`, and how to stop it.

The design is on the Surfaces site ("The Android VM"); this page is the contract for the steps.

## The rules

- **Ferretry never calls an AWS API and never spends by itself.** It does not start, stop, create or resize the VM. Every
  command on this page is one **you** run, with your own AWS login.
- **The script in this repository never runs against AWS.** `scripts/remote/android-vm-bootstrap.sh` runs _on the VM_,
  after you SSH in. It calls no `aws` command and reads no instance metadata. Its tests use stand-ins for the network, apt
  and the SDK.
- **Stop the VM when you are done.** A running VM bills by the hour whether or not a phone is open.
- The worker program (`fyw`) is what connects the VM to Ferretry. The script does **not** install it (it pins no release address
  and holds no pairing code): step 4 below does, and the script prints that it skipped it. A phone shows in the app only while its
  emulator is **running**; starting one from the app is not built, so you start it on the VM (step 4).

## What it costs

| Item                         | Price                                 | Per month                       |
| ---------------------------- | ------------------------------------- | ------------------------------- |
| `m8i.xlarge` (4 vCPU, 16 GB) | about $0.21 an hour, on demand        | about $155 if it runs all month |
| 100 GB `gp3` disk            | about $0.08 per GB-month              | about $8, running or stopped    |
| **Stopped**                  | compute stops billing; the disk stays | **disk only, about $8**         |

These are estimates from list prices read on 18 Dec 2026: check the AWS pricing page for your region before you start.
Nested virtualisation itself adds no charge. Do not attach an Elastic IP: an address you hold costs money while the VM is
stopped, and the ordinary public address simply changes on each start.

## Step 1: What you need once

1. An AWS account and a region. These steps assume the AWS CLI is logged in as you; the console works for every step too.
2. An SSH key pair in that region.
3. A security group that allows **SSH (port 22) from your own address only**, and nothing else inbound. The worker dials
   _out_ to your relay, so no other inbound port is ever needed.

## Step 2: Launch it with nested virtualisation

The setting is made **at launch** (or on a stopped instance); it is not something the VM can switch on for itself. The
instance type must support it; `m8i.xlarge` does ([AWS: nested virtualization](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/amazon-ec2-nested-virtualization.html)).

Console: launch an instance, choose `m8i.xlarge` and Ubuntu Server 24.04 LTS, 100 GB disk, expand **Advanced details**, set
**Nested virtualization** to **Enable**, launch.

Or the CLI:

```sh
aws ec2 run-instances \
  --image-id <ubuntu-24.04-ami-for-your-region> \
  --instance-type m8i.xlarge \
  --cpu-options "NestedVirtualization=enabled" \
  --key-name <your-key> \
  --security-group-ids <your-ssh-only-group> \
  --block-device-mappings 'DeviceName=/dev/sda1,Ebs={VolumeSize=100,VolumeType=gp3}' \
  --tag-specifications 'ResourceType=instance,Tags=[{Key=Name,Value=ferretry-android-vm}]'
```

Already launched without it? Stop the instance, then:

```sh
aws ec2 modify-instance-cpu-options --instance-id <id> --nested-virtualization enabled
```

and start it again (Console: Actions, Instance settings, Change CPU options).

## Step 3: Run the bootstrap on the VM

Copy the one script over from your checkout (it needs nothing else from the repository), then run it on the VM:

```sh
scp scripts/remote/android-vm-bootstrap.sh ubuntu@<the VM's public address>:
ssh ubuntu@<the VM's public address> ./android-vm-bootstrap.sh
```

It takes about ten minutes, mostly the
system image download. It does these steps, in order, and **skips any that are already done**, so a second run changes and
downloads nothing:

1. **KVM check, first.** Fails with a sentence, before it changes anything, when the VM has no `vmx`/`svm` CPU flag (it
   was launched without nested virtualisation: go back to step 2) or no `/dev/kvm` (the module is not loaded).
2. Installs Java 17, `unzip`, `curl` and the libraries the emulator needs, with apt.
3. Adds you to the `kvm` group. A group change reaches only new logins, so the script may stop here and say
   **log out, SSH back in, run it again**. That is expected once.
4. Downloads Google's Android command-line tools (a pinned build, checked against a pinned sha256; a mismatch installs
   nothing).
5. Installs `platform-tools` (`adb`), the emulator, and one Android system image (API 35 by default).
6. Creates two virtual phones, `fy-phone` (Pixel 8) and `fy-tablet` (Pixel Tablet). It never overwrites one that exists.
7. Writes `~/.config/ferretry/android-vm.env` (and sources it from `~/.profile`) so every login finds `adb` and `emulator`. Then runs `emulator -accel-check`, which says "KVM is installed and usable" or why not.
8. **Not done here:** installing and registering the worker (step 4). The script prints that it skipped it.

Settings, all optional, are listed at the top of the script: `ANDROID_VM_API`, `ANDROID_VM_AVDS`, `ANDROID_VM_SDK_ROOT`.

## Step 4: Start the emulator and the worker

On the VM, start a phone and wait until it has booted (the app lists a phone only while it is **running and ready**):

```sh
. ~/.config/ferretry/android-vm.env
emulator -avd fy-phone -no-window -no-audio -gpu swiftshader_indirect &
adb wait-for-device && adb shell getprop sys.boot_completed   # prints 1 when it has booted
adb exec-out screencap -p > phone.png                         # a picture of the screen
```

The first boot takes a few minutes. Stop the emulator with `adb emu kill`.

Then connect the VM as a worker. In the app, Settings › Machines › Add machine shows a pairing link (a live credential: it is for
one machine, and you type it yourself). Install `fyw` on the VM from Ferretry's release for that machine (the `fyw` archive beside `fy`;
[INSTALLATION.md](../INSTALLATION.md)), then:

```sh
fyw register '<the pairing link>'      # once: saves the key (0600) and uses up the code
fyw run --offer android                 # stays connected; `fyw install --offer android` keeps it running across logins and reboots
```

**Know what `--offer android` offers:** every emulator that is running **and your own phone, if it is on the cable and allows USB
debugging: anyone allowed to use phones on this daemon can then see and use it. Unplug it or turn off USB debugging to keep it out.**
Phones that `adb` reaches over the network are listed too. Android is offered only if `adb` sees an emulator defined on the machine or a phone plugged in when the worker
connects; if neither is there the worker says "Not offering android" and does not link for it. Define or plug one in, then start `fyw run` again.

The phone tab then lists `fy-phone` (named by `adb`, for an emulator "Emulator 5554" when adb gives no model), opens it, shows its
screen and takes taps, swipes, long presses, typed text and Back / Home / Recents. **No emulator running means an empty list**: the
empty panel says to start one. Rotate and Shake are greyed with a reason. **Proved on a real emulator on GitHub's Linux runner (the
real `fyw` process and the phones lane), not on a real phone** (see the proof in [remotes.md](remotes.md#the-phones-lane-on-the-worker)).

`fyw install` carries `FYW_HOME`, `FYW_NAME`, `ANDROID_HOME` and `ANDROID_SDK_ROOT` from the shell you run it in into the service (a service does not read `~/.profile`), so run it after `. ~/.config/ferretry/android-vm.env`.

## Step 5: Stop it when you are done

```sh
aws ec2 stop-instances --instance-ids <id>      # stops billing for compute; the disk and the AVDs stay
aws ec2 start-instances --instance-ids <id>     # later: same disk, new public address
aws ec2 terminate-instances --instance-ids <id> # only to delete it for good, disk included
```

Stopping is the habit. A stopped VM keeps its SDK and phones, so a restart needs no bootstrap, only the new address.

## When it fails

| You see                                  | It means                                     | Do                                                      |
| ---------------------------------------- | -------------------------------------------- | ------------------------------------------------------- |
| "no hardware virtualisation"             | Launched without nested virtualisation       | Step 2: stop, modify CPU options, start                 |
| "`/dev/kvm` does not exist"              | Kernel module not loaded                     | `sudo modprobe kvm_intel`; if it errors, same as above  |
| "cannot read and write `/dev/kvm` yet"   | You are not in the `kvm` group in this login | Log out, SSH back in, run the script again              |
| "do not match the pinned sha256"         | The download changed or was damaged          | Nothing was installed; retry, and tell us if it repeats |
| Emulator very slow, `-accel-check` fails | KVM not usable                               | Read what `emulator -accel-check` says                  |

## Where this lives

| Piece                                       | Path                                                               |
| ------------------------------------------- | ------------------------------------------------------------------ |
| The bootstrap                               | `scripts/remote/android-vm-bootstrap.sh`                           |
| Its test (KVM check, idempotence, no AWS)   | `scripts/remote/android-vm-bootstrap.test.ts`                      |
| The worker's Android driver and phones lane | `packages/plugins/remotes/agent/drivers/android`, `…/agent/phones` |
