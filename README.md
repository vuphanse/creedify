# creedify

**Set up Claude Code, Codex and Antigravity with one command.**

## What is it?

I'm Vu. I've been building software for 15 years, and these days I do much of that work with coding agents.

I used to install skills one by one and configure each agent by hand. A skill I used every day in one agent
might be missing from another. Then my apprentice asked for the same setup.

I built **creedify** to keep my agents in sync and make it easy to share the skills, tools, rules and settings I use.

**New to coding agents?** Start with my setup and change it as you learn what works for you.

**Already have your own setup?** Pick just the parts you want. For example, you can use
[ai-whisper](https://github.com/ai-creed/ai-whisper) to have one agent build and another review, or
[ai-cortex](https://github.com/ai-creed/ai-cortex) to help your agents remember your project between sessions.

## What does it do?

**creedify** finds the agents on your machine and lets you choose which ones to set up. You can
[preview the changes](docs/faq.md#what-will-i-see-before-it-changes-anything) before you approve them and keep your
own settings wherever they conflict with mine. The [FAQ](docs/faq.md#which-files-does-it-change) lists which files
**creedify** changes and backs up.

You'll need macOS or Linux, Git and Node.js 22 or newer. Install and start at least one of the three agents before
running this command. For all six parts, you'll also need npm and [Bun](https://bun.sh).

```sh
git clone https://github.com/ai-creed/creedify.git && ./creedify/install.sh
```

On the first run, all six parts are selected. Uncheck any you don't want.

- **General skills** help you shape ideas, write specs, plan work, debug code, write comments and docs, and design
  mobile apps.
- **shakespii** helps you write and check your own skills.
- **ai-whisper** coordinates work between two agents.
- **ai-cortex** gives your agents a shared memory of your project.
- **Phingoo** adds two skills for the Phingoo desktop app.
- **Working setup** applies [my rules](preferences/profiles/personal.json) and my model and effort settings. Higher
  effort can use up your plan faster.

Keep the `creedify` folder. From there, run `git pull && ./install.sh` to update or `./install.sh remove` to undo
the setup. Removal leaves command-line tools installed and shows you how to uninstall them.

## More

- [FAQ](docs/faq.md) covers prerequisites, backups and what each part installs.
- [Options](docs/options.md) lists command-line flags, scripting examples and exit codes.
- [Details](docs/details.md) explains what happens to your files during updates and removal.
- [Writing a part](docs/writing-a-part.md) shows you how to add your own skills and settings.
- [Contributing](CONTRIBUTING.md)

[MIT](LICENSE) license.
