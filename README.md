# IndoTela

Compartilhamento de tela entre dois PCs em **Full HD a 60 fps**, nos dois sentidos ao mesmo tempo. Feito para assistir séries e mostrar a tela para um amigo sem a imagem ficar oscilando.

Aplicativo portátil para Windows (um `.exe` só, sem instalar).

## Como usar
1. Os dois abrem o `IndoTela-portable.exe`.
2. Cada um recebe um código de 6 letras. Um digita o código do outro e clica em **Conectar**.
3. Cada um clica em **Compartilhar minha tela** e escolhe a tela ou a janela.
4. Dois cliques no vídeo do amigo abrem a tela cheia. Esc sai.

## Controle remoto

Com a tela do amigo aberta, clique em **Pedir controle**. Ele precisa clicar em **Permitir controle** toda vez.

- Ele não precisa estar compartilhando: ao permitir, a tela inteira dele aparece para você, e some quando o controle acaba.
- Quem é controlado vê uma faixa vermelha e pode cortar pelo botão **Parar** ou com `Ctrl+Alt+F12`. O traço (–) encolhe a faixa para uma marquinha no topo da tela.
- Não funciona em programas abertos como administrador nem na tela de permissão do Windows. Não use em jogos com anti-cheat.

## Segundo plano e configurações

Fechar ou minimizar deixa o app perto do relógio, pronto para receber pedidos. Para fechar de vez, clique com o botão direito no ícone e escolha **Sair**. No botão ⚙:

- **Iniciar com o Windows**: abre escondido, perto do relógio.
- **Continuar em segundo plano**: ligado por padrão.
- **Permitir silencioso**: os pedidos aparecem só numa janelinha com Permitir e Recusar, sem abrir o app. Durante o controle fica um aviso pequeno na tela.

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
npm run dist       # gera dist/IndoTela-portable.exe e dist/latest.json (publique os dois juntos)
```

## Ícones
Ícone oficial: [`icones/icone-oficial.svg`](icones/icone-oficial.svg) (Modelo 2 com a marca N da Indominus Network). Os outros modelos estão em [`icones/`](icones/).

## Pendências
- [x] Escolher o ícone oficial entre os 4 modelos e colocar no .exe
- [ ] Testar entre duas casas diferentes (internet real)
- [x] Servidor de retransmissão (TURN) funcionando, com a ExpressTURN
- [ ] Avaliar um servidor próprio de sinalização, para não depender do PeerJS gratuito
