# IndoTela

Compartilhamento de tela entre dois PCs em **Full HD a 60 fps**, nos dois sentidos ao mesmo tempo. Feito para assistir séries e mostrar a tela para um amigo sem a imagem ficar oscilando.

Aplicativo portátil para Windows (um `.exe` só, sem instalar).

## Como usar
1. Os dois abrem o IndoTela: o portátil (`IndoTela-portable.exe`) ou o instalado (`IndoTela-instalador.exe`).
2. Cada um recebe um código de 6 letras. Um digita o código do outro e clica em **Conectar**.
3. Cada um clica em **Compartilhar minha tela** e escolhe a tela ou a janela.
4. Dois cliques no vídeo do amigo abrem a tela cheia. Esc sai.

## Controle remoto

Com a tela do amigo aberta, clique em **Pedir controle**. Ele precisa clicar em **Permitir controle** toda vez.

- Ele não precisa estar compartilhando: ao permitir, a tela inteira dele aparece para você, e some quando o controle acaba.
- Quem é controlado vê uma faixa vermelha e pode cortar pelo botão **Parar** ou com `Ctrl+Alt+F12`. O traço (–) encolhe a faixa para uma marquinha no topo da tela.

Durante o controle aparece um mouse só: o de quem controla. O ponteiro do PC controlado fica transparente para não sair no vídeo, e o dono vê uma setinha no lugar (`control-cursor.js`). Se o app travar, um processo vigia devolve os ponteiros do Windows.

Para clicar em programas abertos como administrador, veja a opção mais abaixo. A tela de permissão do Windows não pode ser controlada. Não use em jogos com anti-cheat.

## Segundo plano e configurações

Fechar ou minimizar deixa o app perto do relógio, pronto para receber pedidos. Para fechar de vez, clique com o botão direito no ícone e escolha **Sair**. No botão ⚙:

- **Iniciar com o Windows**: abre escondido, perto do relógio, e já procura atualização.
- **Continuar em segundo plano**: ligado por padrão.
- **Permitir silencioso**: os pedidos aparecem só numa janelinha com Permitir e Recusar, sem abrir o app. Durante o controle fica um aviso pequeno na tela.

Com o botão direito no ícone perto do relógio, sem abrir o app, dá para:

- compartilhar a tela escolhendo qual monitor, trocar de monitor ou parar;
- ligar e desligar o som do seu PC que vai para o amigo, e o som do amigo que você ouve.

O app procura atualização ao abrir e a cada 5 minutos. Em segundo plano ele se atualiza sozinho, mas espera se você estiver conectado ou compartilhando.

## Acesso sem permissão (opcional)

Para entrar num PC sem ninguém clicar em Permitir. Vem desligado.

1. No PC que vai ser acessado, abra o ⚙, ligue **Acesso sem permissão**, crie uma senha e marque quem pode entrar.
2. Quem vai acessar clica em Conectar, digita a senha (dá para lembrar) e clica em Pedir controle.

- Precisa das duas coisas: estar na lista **e** saber a senha. A senha não passa pela internet, só uma prova de que a pessoa a conhece, ligada àquela conexão.
- 5 senhas erradas bloqueiam a entrada com senha por 15 minutos.
- O aviso de controle continua aparecendo. Cortar o controle suspende a entrada sem permissão por 10 minutos.
- O PC precisa estar ligado, sem suspender e sem a tela bloqueada, com o IndoTela aberto.

## Janelas de administrador (opcional)

O Windows ignora cliques de programas comuns em janelas de administrador. Na versão **instalada**, a opção **Mexer em janelas de administrador** faz o IndoTela abrir como administrador, por uma tarefa agendada criada com uma autorização só. No portátil ela não existe, porque qualquer programa poderia trocar o `.exe`. A tela de login e a tela escura do "Deseja permitir?" continuam fora do alcance.

## Firewall do Windows

O app se abre sempre da mesma pasta (`%TEMP%\IndoTela-<nome do .exe>-app`), então o firewall pergunta uma vez só. Se você mudar o nome do `.exe`, ele pergunta de novo. Quem faz isso é o `scripts/patch-portable.js`, que roda no `npm run dist`.

## Como funciona
- **Electron + WebRTC**, com o vídeo indo direto de um PC para o outro (P2P).
- O servidor gratuito do **PeerJS** é usado só para os dois se acharem pelo código.
- Se a conexão direta for impossível (CGNAT), o vídeo passa por um servidor de retransmissão (TURN) da **ExpressTURN**. O usuário e a senha ficam em `turn-config.json`, que vai dentro do `.exe` mas fica fora do Git. Para gerar o `.exe` você mesmo, copie `turn-config.example.json` para `turn-config.json` e preencha com o seu servidor.
- **Atualização automática:** ao abrir, o `.exe` lê o `latest.json` da última versão publicada, baixa a versão nova, confere o SHA-256, troca o arquivo e reabre.
- A resolução e os 60 fps ficam travados (`degradationPreference: maintain-framerate-and-resolution`). A faixa de bitrate é fixada no SDP para a qualidade não oscilar.
- O vídeo é comprimido pela placa de vídeo (H.264 via Media Foundation). Também dá para escolher VP9 ou AV1.
- Os números no canto do vídeo mostram resolução, fps, Mbps, codec, ping, se a conexão é direta e o que está limitando a qualidade.

## Desenvolvimento
```
npm install
npm start          # roda o app
npm run dist       # gera dist/IndoTela-portable.exe, dist/IndoTela-instalador.exe e dist/latest.json (publique os três juntos)
```

## Ícones
Ícone oficial: [`icones/icone-oficial.svg`](icones/icone-oficial.svg) (Modelo 2 com a marca N da Indominus Network). Os outros modelos estão em [`icones/`](icones/).

## Pendências
- [x] Escolher o ícone oficial entre os 4 modelos e colocar no .exe
- [ ] Testar entre duas casas diferentes (internet real)
- [x] Servidor de retransmissão (TURN) funcionando, com a ExpressTURN
- [ ] Avaliar um servidor próprio de sinalização, para não depender do PeerJS gratuito
