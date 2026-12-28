# Build context is next/ (or the root of the standalone deployment bundle).
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY Directory.Build.props .
COPY WebAdmin/Nexus.WebAdmin.csproj WebAdmin/
RUN dotnet restore WebAdmin/Nexus.WebAdmin.csproj
COPY Core/WebAdminProtocol.cs Core/WindowsReleaseProof.cs Core/
COPY WebAdmin/Program.cs WebAdmin/Store.cs WebAdmin/Enterprise.cs WebAdmin/CustomerDownloads.cs WebAdmin/
COPY WebAdmin/wwwroot/ WebAdmin/wwwroot/
RUN dotnet publish WebAdmin/Nexus.WebAdmin.csproj -c Release --no-restore -p:UseAppHost=false -o /out

FROM mcr.microsoft.com/dotnet/aspnet:10.0
WORKDIR /app
RUN mkdir -p /data && chown "$APP_UID" /data && chmod 700 /data
COPY --from=build /out/ .
ENV NEXUS_WEB_DATA=/data ASPNETCORE_HTTP_PORTS=8080
EXPOSE 8080
USER $APP_UID
ENTRYPOINT ["dotnet","Nexus.WebAdmin.dll"]
