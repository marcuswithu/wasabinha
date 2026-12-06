# Wasabinha

Painel da Wasabi: dados principais (alimentação, saúde, banhos, veterinária) e registro de remédios.

- `public/index.html`: a página (feita para celular).
- `api/wasabi.js`: API que lê e grava o registro de remédios no Vercel Blob (armazenamento privado).
- `data/wasabi.json`: dados fixos da Wasabi. Edite este arquivo e faça commit para atualizar a página.
- Variável de ambiente `APP_PIN`: PIN para abrir a página e gravar doses. Para trocar, altere na Vercel (Settings, Environment Variables) e faça um novo deploy.

O registro de doses fica no Blob da Vercel, não neste repositório.
