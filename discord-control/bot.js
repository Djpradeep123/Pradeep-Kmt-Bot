require("dotenv").config();
const {
  Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder,
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle
} = require("discord.js");

const { DISCORD_BOT_TOKEN, DISCORD_CLIENT_ID, DISCORD_GUILD_ID, DISCORD_OWNER_ID } = process.env;
if (!DISCORD_BOT_TOKEN || !DISCORD_CLIENT_ID || !DISCORD_GUILD_ID || !DISCORD_OWNER_ID) {
  console.error("Missing Discord configuration. Copy .env.example to .env and fill the values locally, including DISCORD_OWNER_ID.");
  process.exit(1);
}

const commands = [
  new SlashCommandBuilder().setName("panel").setDescription("Show the Pradeep KMT control panel"),
  new SlashCommandBuilder().setName("help").setDescription("Show setup and safety information")
].map(command => command.toJSON());

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

async function registerCommands() {
  const rest = new REST({ version: "10" }).setToken(DISCORD_BOT_TOKEN);
  await rest.put(Routes.applicationGuildCommands(DISCORD_CLIENT_ID, DISCORD_GUILD_ID), { body: commands });
  console.log("Discord slash commands registered for the configured test server.");
}

function makePanel() {
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle("PRadeep KMT • WhatsApp Bot")
    .setDescription("Discord control panel preview\n\n**Connection:** Not linked yet\n**Auto Posting:** Not available\n**Auto Reply:** Not available\n**Gemini AI:** Not available")
    .addFields(
      { name: "Mode", value: "Preview only", inline: true },
      { name: "Safety", value: "WhatsApp controls are locked until a private, authenticated bridge is added.", inline: true }
    )
    .setFooter({ text: "This Discord bot does not host or start your WhatsApp process." })
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("wa_status").setLabel("Refresh Status").setStyle(ButtonStyle.Secondary).setEmoji("🔄").setDisabled(true),
    new ButtonBuilder().setCustomId("wa_posting").setLabel("Auto Posting").setStyle(ButtonStyle.Success).setEmoji("📷").setDisabled(true),
    new ButtonBuilder().setCustomId("wa_reply").setLabel("Auto Reply").setStyle(ButtonStyle.Primary).setEmoji("💬").setDisabled(true),
    new ButtonBuilder().setCustomId("wa_logs").setLabel("View Logs").setStyle(ButtonStyle.Secondary).setEmoji("📋").setDisabled(true)
  );
  return { embeds: [embed], components: [row] };
}

client.once("ready", () => console.log(`Discord control panel online as ${client.user.tag}`));
client.on("interactionCreate", async interaction => {
  if (!interaction.isChatInputCommand()) return;
  if (interaction.user.id !== DISCORD_OWNER_ID) {
    await interaction.reply({ content: "⛔ This control panel is restricted to its configured owner.", ephemeral: true });
    return;
  }
  if (interaction.commandName === "panel") {
    await interaction.reply({ ...makePanel(), ephemeral: true });
  } else if (interaction.commandName === "help") {
    await interaction.reply({
      content: [
        "**Pradeep KMT Discord Control — setup**",
        "1. Create a Discord application and bot in the Developer Portal.",
        "2. Invite it to a private test server with the bot and application-command scopes.",
        "3. Copy this folder's .env.example to .env and fill the three values locally.",
        "4. Run `npm install`, then `npm start` inside this folder.",
        "",
        "This is a safe UI preview only. Buttons remain disabled until a separately authenticated bridge is designed and tested. Never post your bot token or WhatsApp credentials in chat or GitHub."
      ].join("\n"),
      ephemeral: true
    });
  }
});

(async () => {
  try {
    await registerCommands();
    await client.login(DISCORD_BOT_TOKEN);
  } catch (error) {
    console.error("Discord startup failed:", error.message);
    process.exit(1);
  }
})();
