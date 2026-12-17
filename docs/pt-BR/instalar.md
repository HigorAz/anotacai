# Instalando o Anotaçaí

Baixe, abra e autorize uma vez. Esta página tem cada passo, o que cada aviso quer dizer e como atualizar ou
remover o app. In English: [../install.md](../install.md).

| O seu computador | Download |
|---|---|
| Mac com Apple silicon, macOS 14.2 ou mais novo | [Anotacai-mac-arm64.dmg](https://github.com/HigorAz/anotacai/releases/latest/download/Anotacai-mac-arm64.dmg) |
| Windows 11, 64 bits (experimental) | [Anotacai-Setup-win-x64.exe](https://github.com/HigorAz/anotacai/releases/latest/download/Anotacai-Setup-win-x64.exe) |

Os dois são grátis e não pedem conta. O que mudou em cada versão está na
[página de versões](https://github.com/HigorAz/anotacai/releases).

O app em si é em inglês, então os nomes de botões e menus aparecem aqui como estão na tela. As transcrições
saem no idioma falado, português incluído.

## O que você precisa

- **Um Mac:** com Apple silicon (menu Apple, Sobre Este Mac: a linha Chip diz Apple M1 ou mais novo) e macOS
  14.2 ou mais novo. Não há download para Mac com Intel; o app nunca foi montado nem usado em um.
- **Ou Windows 11**, 64 bits. O Windows foi bem menos usado que o app do Mac, então espere arestas.
- **Uns 1,5 GB livres em disco:** o app e os modelos de fala que ele baixa na primeira vez (uns 530 MB de
  download, 710 MB em disco).
- **Memória:** o modelo de fala ocupa mais de um gigabyte enquanto trabalha.
- **Internet, uma vez,** para esses modelos. Depois disso tudo roda no computador.
- **Só para os resumos:** o Claude Code no computador, ou uma chave da API do Claude. O resto funciona sem.

## No Mac

1. **Baixe** o [Anotacai-mac-arm64.dmg](https://github.com/HigorAz/anotacai/releases/latest/download/Anotacai-mac-arm64.dmg)
   e abra. Uma janela mostra o Anotaçaí ao lado de um atalho para Aplicativos.
2. **Arraste o Anotaçaí para Aplicativos.** Depois ejete o disco Anotaçaí na barra lateral do Finder.
3. **Abra o Anotaçaí** pela pasta Aplicativos, ou pelo Spotlight.
4. **Autorize, uma vez.** Na primeira vez o macOS bloqueia o app e diz que não conseguiu verificar se ele tem
   software malicioso (as palavras mudam de uma versão do macOS para outra). Feche a mensagem em OK; não
   mova o app para o Lixo. Depois:
   - abra **Ajustes do Sistema, Privacidade e Segurança**;
   - role até Segurança, onde uma linha diz que o Anotaçaí foi bloqueado;
   - clique em **Abrir Mesmo Assim** e confirme com a sua senha ou o Touch ID.

   O botão Abrir Mesmo Assim fica lá por mais ou menos uma hora depois que você tentou abrir o app. Se ele
   sumiu, abra o app de novo e volte. No macOS 14 há um caminho mais curto: segure Control, clique no app,
   escolha Abrir e depois Abrir.
5. **Siga a janela de configuração** (próxima seção). Quando terminar, o Anotaçaí fica na barra de menus,
   no canto superior direito da tela. Ele não tem janela própria nem ícone no Dock.

### Por que o macOS avisa

Um desenvolvedor pode pagar à Apple, todo ano, por um certificado; a Apple então confere cada versão e o
macOS abre o app sem dizer nada. Este projeto não tem um. É só isso que o aviso diz: o macOS não sabe quem
fez o app. Ele não diz que encontrou algo nele.

No que você pode confiar no lugar disso: o código é público, e o download é montado a partir dele pelo
GitHub, às claras, e não no computador de alguém. [Conferindo um download](#conferindo-um-download), mais
abaixo, mostra como ver isso no arquivo que você tem.

### A janela de configuração, e o que o macOS pergunta

A janela de configuração abre na primeira vez. Até ela ser concluída você pode abri-la de novo: clique com o
botão direito no ícone da barra de menus, Set up Anotaçaí...

- **Meeting notes:** a pasta onde ficam os arquivos das suas reuniões. O padrão é `~/notes/meetings/`.
- **Calendar:** Allow calendar access lê os calendários que o seu Mac já tem (Ajustes do Sistema, Contas de
  Internet), inclusive uma conta Exchange do trabalho. Ou conecte a Microsoft com um clique, ou cole um link
  de calendário. O Google precisa de um passo a mais por enquanto: veja Calendars no
  [manual](../guide.md) (em inglês).
- **Microphone:** Allow microphone.
- **Speech model:** Download. Dá para pausar, e você pode gravar antes de ele chegar.

O macOS pede cada permissão uma vez, com estes textos (em inglês):

| Permissão | Quando | O que o macOS mostra |
|---|---|---|
| Calendários | Allow calendar access | Anotaçaí reads your calendar to show your next meeting. |
| Microfone | Allow microphone, ou a primeira gravação | Anotaçaí records your microphone while you are recording a meeting. Audio stays on this computer. |
| Áudio do sistema | A primeira gravação | Anotaçaí records the other side of the call while you are recording a meeting. Audio stays on this computer. |
| Acessibilidade | Só se você ligar o ditado | O macOS leva você a Privacidade e Segurança, Acessibilidade |

O Anotaçaí nunca pede Gravação de Tela. Uma permissão que você negou pode ser ligada depois em Ajustes do
Sistema, Privacidade e Segurança.

Para ele abrir junto com o Mac: botão direito no ícone da barra de menus, Launch at login.

Em seguida: [primeiros-passos.md](primeiros-passos.md), os seus primeiros dez minutos.

## No Windows

1. **Baixe** o [Anotacai-Setup-win-x64.exe](https://github.com/HigorAz/anotacai/releases/latest/download/Anotacai-Setup-win-x64.exe)
   e execute. O navegador pode perguntar antes se você quer manter o arquivo: mantenha.
2. **Autorize, uma vez.** O Windows mostra "O Windows protegeu o computador". Clique em **Mais informações**
   e depois em **Executar assim mesmo**. O motivo é o mesmo do Mac: o instalador não tem um certificado
   comprado para ele.
3. O instalador não pergunta nada. Ele instala só para o seu usuário e não pede administrador. Quando
   termina, o Anotaçaí abre; se não abrir, abra pelo menu Iniciar.
4. **Siga a janela de configuração.** As suas anotações vão para `%USERPROFILE%\Anotacai\meetings\`, a não
   ser que você escolha outra pasta, e o calendário é conectado entrando na Microsoft, ou por um link de
   calendário.
5. O Anotaçaí fica na bandeja, no canto inferior direito. O Windows pode escondê-lo atrás da setinha que
   fica ali: arraste para fora para deixá-lo à vista.

O que muda em relação ao Mac está no [manual](../guide.md), em Windows.

## Conferindo um download

Não é obrigatório. É para quando você quer saber que o arquivo que tem é o que foi montado aqui.

Toda versão tem um arquivo `SHA256SUMS.txt` com a soma de verificação dos dois downloads. No Mac, na pasta
onde estão o download e esse arquivo:

```sh
shasum -a 256 --ignore-missing -c SHA256SUMS.txt
```

A resposta é `Anotacai-mac-arm64.dmg: OK`. Qualquer outra coisa, `FAILED` ou `no file was verified`, não é
um resultado bom.

No Windows, compare a saída deste comando com a linha do `SHA256SUMS.txt` (maiúsculas ou minúsculas não
fazem diferença):

```powershell
Get-FileHash Anotacai-Setup-win-x64.exe -Algorithm SHA256
```

Uma soma que confere diz que o arquivo chegou inteiro e é o que a versão lista. Ela não diz onde o arquivo
foi montado. Para isso o GitHub guarda um registro assinado. Com a ferramenta de linha de comando do GitHub
(`gh`, instalada e com login feito):

```sh
gh attestation verify Anotacai-mac-arm64.dmg --repo <dono>/<repositório> \
  --signer-workflow <dono>/<repositório>/.github/workflows/release.yml
```

onde `<dono>/<repositório>` é o final do endereço deste repositório. A resposta traz o commit e a tag de
onde o arquivo saiu, ou falha para um arquivo que o workflow de release deste repositório não montou.

## Atualizando

O Anotaçaí não se atualiza sozinho e não procura versões novas: ele não chama nenhum servidor do projeto,
porque não existe um. Para ficar sabendo, acompanhe o repositório no GitHub (Watch, Custom, Releases).

- **Mac:** feche o Anotaçaí (botão direito no ícone da barra de menus, Quit), baixe a nova imagem de disco e
  arraste o Anotaçaí para Aplicativos de novo. Escolha Substituir. O macOS pede para você autorizar a cópia
  nova mais uma vez (Abrir Mesmo Assim), como faz com todo download. As permissões de microfone, áudio do
  sistema e calendário devem continuar: toda versão é assinada com o mesmo certificado, que é o que o macOS
  leva em conta. Se ele pedir de novo, autorize de novo.
- **Windows:** execute o instalador novo. Ele substitui a versão antiga.

As suas configurações, logins, modelos e arquivos de reunião não ficam dentro do app, então uma atualização
não mexe neles. Settings, About mostra qual build você tem.

## Removendo

**Mac**

1. Se ele abre junto com o Mac, desligue isso: botão direito no ícone da barra de menus, Launch at login.
2. Para encerrar os logins de calendário: Settings, Calendars, Disconnect em cada conta.
3. Feche o Anotaçaí e mova-o de Aplicativos para o Lixo.

Isso remove o app e deixa o que ele escreveu:

| O quê | Onde | Remover? |
|---|---|---|
| Os arquivos das suas reuniões | A pasta de anotações que você escolheu, `~/notes/meetings/` por padrão, e `~/notes/daily/` | São seus: Markdown simples, legível sem o app |
| Gravações ainda não apagadas, os modelos de fala, configurações, logins salvos | `~/Library/Application Support/Anotacai/` | Apague a pasta para remover tudo |

Três coisas ficam fora dessas pastas:

- As permissões que você deu continuam listadas nos Ajustes do Sistema até você removê-las por lá, ou pelo
  Terminal: `tccutil reset All app.anotacai.desktop`.
- Se você conectou o Claude aos arquivos das suas reuniões, essa conexão fica nas configurações do próprio
  Claude e passa a apontar para um app que não existe mais. Remova por lá: `claude mcp remove anotacai` no
  Claude Code, ou a entrada `anotacai` em
  `~/Library/Application Support/Claude/claude_desktop_config.json` no Claude Desktop.
- A chave que protegia os seus logins salvos continua nas chaves do sistema (login). Sem a pasta acima, ela
  não abre nada.

**Windows**

Configurações, Aplicativos, Aplicativos instalados, Anotacai, Desinstalar. O que ele escreveu fica em
`%APPDATA%\Anotacai\` (dados do app) e em `%USERPROFILE%\Anotacai\` (os arquivos das suas reuniões) até você
apagar essas pastas. Uma conexão com o Claude se remove como no Mac; o Claude Desktop guarda o arquivo dele
em `%APPDATA%\Claude\`.

## Quando algo dá errado

- **Não aparece o botão Abrir Mesmo Assim.** Ele só aparece depois que você tentou abrir o app, por mais ou
  menos uma hora. Abra o app mais uma vez e olhe de novo em Privacidade e Segurança.
- **O botão Abrir Mesmo Assim está apagado, ou não há como passar do aviso.** Um computador configurado por
  uma empresa ou escola pode proibir apps como este. É uma regra deles, não um defeito: fale com quem cuida
  do computador.
- **"Anotaçaí está danificado e não pode ser aberto."** O download não chegou inteiro. Apague, baixe de novo
  e confira como explicado acima.
- **Nada acontece quando você abre.** Olhe a barra de menus: o Anotaçaí não tem janela nem ícone no Dock. Em
  uma barra de menus cheia o ícone pode ficar escondido atrás do recorte da tela; feche outro app da barra
  para abrir espaço.
- **O outro lado da chamada não aparece na transcrição.** O macOS pede o áudio do sistema na primeira
  gravação. Se você negou, ligue em Ajustes do Sistema, Privacidade e Segurança.
- **O Google Agenda não é oferecido com um clique.** Por enquanto o download não leva um registro no Google.
  Use o calendário do próprio Mac (adicione a conta Google em Ajustes do Sistema, Contas de Internet), ou
  veja Calendars no [manual](../guide.md) para fazer um registro seu.
- **Mac com Intel.** Não há download. O [building.md](../building.md) (em inglês) explica como montar a
  partir do código, sem teste em Intel.
- **Qualquer outra coisa:** a [página de issues](https://github.com/HigorAz/anotacai/issues). Deixe de fora
  gravações, transcrições e nomes de pessoas reais.
