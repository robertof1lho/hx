class Hx < Formula
  desc "Harness executor: execute multi-step workflows with built-in orchestration and validation"
  homepage "https://github.com/robertof1lho/hx"
  license "Proprietary"

  # Precisa vir ANTES dos blocos url: o corpo da classe é avaliado de cima
  # para baixo, então um `version` declarado depois deixa o #{version}
  # interpolado das URLs vazio (.../download/v/hx-darwin-arm64).
  version "0.1.0"

  if OS.mac?
    if Hardware::CPU.arm?
      url "https://github.com/robertof1lho/hx/releases/download/v#{version}/hx-darwin-arm64"
      sha256 ENV["HX_SHA256_DARWIN_ARM64"] || ""
    else
      url "https://github.com/robertof1lho/hx/releases/download/v#{version}/hx-darwin-x64"
      sha256 ENV["HX_SHA256_DARWIN_X64"] || ""
    end
  elsif OS.linux?
    if Hardware::CPU.arm? && Hardware::CPU.is_64_bit?
      url "https://github.com/robertof1lho/hx/releases/download/v#{version}/hx-linux-arm64"
      sha256 ENV["HX_SHA256_LINUX_ARM64"] || ""
    else
      url "https://github.com/robertof1lho/hx/releases/download/v#{version}/hx-linux-x64"
      sha256 ENV["HX_SHA256_LINUX_X64"] || ""
    end
  else
    odie "Unsupported platform: #{OS.kernel_name}"
  end

  def install
    # Copia o executável para bin
    bin.install Dir.glob("hx-*").first => "hx"

    # Torna executável
    chmod 0755, bin/"hx"

    # Shell completions (opcional, se incluído no release)
    if File.exist?("completions/hx.bash")
      bash_completion.install "completions/hx.bash"
    end
    if File.exist?("completions/hx.zsh")
      zsh_completion.install "completions/hx.zsh" => "_hx"
    end
  end

  def test
    # Testa se o executável funciona
    assert_match /hx version/, shell_output("#{bin}/hx version")

    # Testa `hx doctor` para diagnóstico
    system "#{bin}/hx", "doctor"
  end

  # Cria shim para chamadas de "hx"
  def post_install
    # Se ~/.hx não existe, cria estrutura padrão
    system "#{bin}/hx", "init" if !File.directory?(File.expand_path("~/.hx"))
  end
end
