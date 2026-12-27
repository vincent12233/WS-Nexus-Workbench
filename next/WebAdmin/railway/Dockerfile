# Standalone linux-x64 publish directory, not the desktop repository.
FROM mcr.microsoft.com/dotnet/aspnet:10.0
WORKDIR /app
COPY publish/ ./
COPY start.sh /usr/local/bin/start-nexus
RUN test -x /usr/bin/setpriv && sed -i 's/\r$//' /usr/local/bin/start-nexus && chmod 0555 /usr/local/bin/start-nexus
ENV NEXUS_WEB_DATA=/data ASPNETCORE_HTTP_PORTS=8080
EXPOSE 8080
# Only the volume bootstrap needs root. start-nexus drops privileges before .NET starts.
USER 0
ENTRYPOINT ["/usr/local/bin/start-nexus"]
