# Primeiros passos

Os seus primeiros dez minutos com o Anotaçaí, da janela de configuração até um arquivo de reunião que você
consegue ler. Supõe que o app já está instalado ([instalar.md](instalar.md)). Tudo aqui está explicado por
inteiro no [manual](../guide.md) (em inglês); esta página é o caminho curto. In English:
[../getting-started.md](../getting-started.md).

O app em si é em inglês, então os nomes de botões e menus aparecem aqui como estão na tela.

## O que é o Anotaçaí, em um minuto

É um app pequeno que fica na barra de menus (na bandeja, no Windows). Ele sabe qual é a sua próxima reunião
e, quando você manda, grava a chamada: o seu microfone e o som do computador, sem nenhum robô entrando. Ele
escreve o que foi dito, no seu computador, e deixa um arquivo de texto simples para cada reunião, com as
suas anotações, a transcrição e, se você quiser, um resumo.

Três coisas que ele não faz: não manda áudio para lugar nenhum, não grava nada que você não autorizou, e não
tem conta nem servidor.

## 1. Conclua a janela de configuração

Ela abre na primeira vez e pede quatro coisas:

1. **Onde ficam as suas anotações.** Qualquer pasta. Se você usa um app de notas que lê Markdown (o
   Obsidian, por exemplo), aponte para dentro da pasta dele.
2. **O seu calendário.** No Mac, Allow calendar access é o mais rápido: lê os calendários que o Mac já tem.
   Ou entre na Microsoft, ou cole um link de calendário. Dá para pular e gravar na mão.
3. **O microfone.** Autorize.
4. **O modelo de fala.** Clique em Download (uns 490 MB). Você pode seguir em frente enquanto ele chega.

## 2. Olhe a barra de menus

Clique no ícone. A janela que abre mostra as reuniões de hoje, cada uma com **Join** (entrar) e **Rec**
(gravar), e embaixo **Start recording now** e **Settings**. A própria barra de menus mostra a sua próxima
reunião e uma contagem regressiva. Um clique com o botão direito no ícone abre o menu: Import audio or
video..., Launch at login, Quit.

## 3. Grave alguma coisa

O teste mais rápido não precisa de reunião: clique em **Start recording now**, fale algumas frases e pare
pela barra vermelha no alto da mesma janela. Uma janelinha pede um nome.

No dia a dia você quase não aperta esse botão:

- **Um minuto antes de uma reunião** aparece um cartão no canto com **Join** e **Join and record**.
- **Quando uma chamada começa**, em qualquer app, uma janelinha no alto da tela pergunta **Record this
  call?** Nada é gravado até você clicar em Record.
- **Quando a chamada termina**, o Anotaçaí percebe o silêncio, conta 30 segundos e para sozinho.

A primeira gravação faz o macOS pedir o áudio do sistema: é o outro lado da chamada. Autorize.

Enquanto grava, a barra de menus mostra um `● REC` vermelho. Essa marca está sempre lá quando há uma
gravação em andamento.

**Avise as pessoas que você grava.** As leis e as regras de cada trabalho mudam, e acertar isso é com você.
A barra vermelha tem **Copy notice**, que põe uma frase curta na área de transferência para você colar no
chat da chamada.

## 4. Acompanhe ao vivo e anote

Com uma gravação em andamento, clique com o botão direito no ícone e escolha **Live transcript and notes**.
Um lado vai se enchendo com o que é dito; o outro é seu, para digitar. Cada linha que você começa ganha o
horário na frente, e assim as suas anotações ficam alinhadas com a transcrição. Uma captura de tela que está
na área de transferência entra como imagem.

## 5. Leia o arquivo da reunião

Quando a gravação para, a transcrição é finalizada e escrita na sua pasta de anotações, em um arquivo com
nome como `2026-11-24 1500 Team Sync.md`:

```markdown
## Summary
## Action items
## My notes
## Transcript
[00:00:12] Me: ...
[00:00:19] Others: ...
```

É um arquivo de texto comum. Renomeie, edite, leve para qualquer app de notas. `Me` é o seu microfone e
`Others` é o som do computador; quando consegue, o Anotaçaí separa as outras vozes e dá nome a elas pelo
convite.

## 6. Experimente o ditado

Segure `Control+Alt+D`, fale e solte: o que você disse é digitado onde está o cursor, em qualquer app. No
Mac isso pede mais uma permissão, Acessibilidade, e Settings, Dictation mostra o caminho.

## 7. Resumos, se você quiser

Os resumos ficam desligados até você ligar, porque mandam texto para fora: a transcrição e as suas
anotações de uma reunião vão para o Claude, e só das reuniões que você permitir. Isso, um resumo prévio (brief) de
uma reunião que uma regra sua permita, e a conexão com o Claude descrita abaixo são os únicos caminhos pelos
quais o seu texto sai do computador, e os três ficam desligados até você ligar.

Settings, Claude: escolha como o Claude é acessado (o Claude Code neste computador, ou uma chave da API do
Claude) e ligue Summaries by Claude. Depois de cada reunião, a janela da barra de menus pergunta Yes ou Not
this one.

A mesma página pode conectar o Claude aos arquivos das suas reuniões, para você perguntar ao Claude Code ou
ao Claude Desktop coisas como "o que decidimos sobre a data do lançamento?" e ele procurar nas suas
anotações, neste computador.

## Alguns ajustes que valem uma olhada

| Onde | O quê |
|---|---|
| Settings, Rules | Sempre gravar, ou nunca gravar, uma reunião, uma série ou uma pessoa |
| Settings, Hotkeys | Entrar na próxima `Control+Alt+J`, gravar `Control+Alt+R`, pausar `Control+Alt+P`, ditar `Control+Alt+D` |
| Settings, Recording | Por quanto tempo o áudio é guardado (sete dias por padrão) e o idioma das suas reuniões |
| Settings, Speakers | Dar nome às vozes de uma reunião, e a memória de vozes (desligada por padrão) |
| Settings, Calendars | Mais contas, links de calendário, e o Google por um registro seu |

## Para onde ir depois

- [O manual](../guide.md) (em inglês): tudo o que o app faz, na ordem em que você encontra.
- [SECURITY.md](../../SECURITY.md) (em inglês): o que fica guardado onde, e o pouco que sai do computador.
- [instalar.md](instalar.md): como atualizar e remover o app.
- A [página de issues](https://github.com/HigorAz/anotacai/issues), para dúvidas e problemas.
